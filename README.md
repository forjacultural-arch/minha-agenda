# Minha agenda

App web instalável, mobile-first, para rotina recorrente e eventos. A interface e os dados locais funcionam sem conta; a conexão com Supabase adiciona cadastro por e-mail/senha, recuperação, login Google e sincronização com isolamento por usuário.

## Executar localmente

Sirva esta pasta em HTTP (service workers não funcionam em `file://`):

```sh
python3 -m http.server 4173
```

Abra `http://localhost:4173`. Os dados locais ficam no armazenamento do navegador. Exporte um backup JSON em **Configurações**.

## Conta e sincronização

1. Crie um projeto Supabase e execute `supabase/schema.sql` no SQL Editor.
2. Em Authentication, habilite confirmação de e-mail e, se quiser, o provedor Google. Configure a URL de redirecionamento OAuth para a URL pública do app.
3. A URL do projeto e a chave pública `anon`/`publishable` informadas pelo proprietário já vêm pré-configuradas no app publicado. Elas são públicas por projeto e podem ser usadas pelo navegador; nunca use a `service_role` nele.
4. Execute `supabase/schema.sql` no SQL Editor para criar as tabelas e políticas. Depois use **Entrar ou criar conta**. A política RLS limita cada linha ao `auth.uid()` correspondente.

O conteúdo inteiro da agenda do usuário é salvo em uma linha JSON. Alterações são salvas localmente e sincronizadas quando há conexão; uma versão remota mais recente prevalece ao entrar em outro aparelho, enquanto edições locais com data mais nova são enviadas.

## Notificações

O app pode enviar lembretes push mesmo fechado. O backend é uma Supabase Edge Function sem bibliotecas de terceiros: calcula os horários no fuso do aparelho, ignora trechos pausados, cifra o payload Web Push e remove inscrições expiradas.

1. Execute `supabase/schema.sql` no SQL Editor. Ele cria as tabelas de inscrições e deduplicação, com RLS para que cada usuário só gerencie as próprias inscrições.
2. Gere um par VAPID **uma vez** em uma máquina confiável. Guarde a chave privada como segredo e nunca a coloque no app ou no Git:

   ```sh
   node -e 'const c=require("node:crypto").createECDH("prime256v1"); c.generateKeys(); console.log("VAPID_PUBLIC_KEY="+c.getPublicKey(undefined,"uncompressed").toString("base64url")); console.log("VAPID_PRIVATE_KEY="+c.getPrivateKey().toString("base64url"))'
   openssl rand -hex 32
   ```

   A última linha gera o valor de `CRON_SECRET`. Mantenha-o privado.
3. Implante a função e cadastre os secrets apenas no ambiente Supabase (substitua os valores entre `<...>`; não os salve nos arquivos do app):

   ```sh
   supabase functions deploy send-reminders --project-ref <project-ref>
   supabase secrets set --project-ref <project-ref> \
     VAPID_PUBLIC_KEY=<vapid-public-key> \
     VAPID_PRIVATE_KEY=<vapid-private-key> \
     VAPID_SUBJECT=mailto:voce@example.com \
     CRON_SECRET=<secret-gerado-com-openssl>
   ```

   `SUPABASE_URL` e `SUPABASE_SERVICE_ROLE_KEY` são fornecidos pelo Supabase à função. A chave `service_role` e a chave VAPID privada ficam somente no servidor.
4. No Vault do Supabase, salve a URL pública da função (`https://<project-ref>.supabase.co/functions/v1/send-reminders`) como `minha_agenda_function_url` e o mesmo valor de `CRON_SECRET` como `minha_agenda_cron_secret`. Habilite as extensões Vault, `pg_cron` e `pg_net`, depois execute `supabase/schedule.sql`; ele agenda a função a cada minuto e limpa chaves de deduplicação antigas.
5. Em **Configurações → Configurar conexão**, informe também a `VAPID_PUBLIC_KEY`. Entre na conta, ative push neste aparelho e marque **Avisar** e a antecedência desejada em cada rotina/evento.

O segredo do agendador é comparado no servidor em tempo constante; a função não aceita chamadas sem ele. O envio tem deduplicação por aparelho e lembrete. Configure e teste em HTTPS. No iPhone, notificações web só funcionam depois de instalar o app na tela inicial (iOS 16.4 ou superior). Se o navegador não oferecer push ou a permissão for negada, os lembretes aparecem dentro do app enquanto ele estiver aberto.

Os testes do cálculo de pausas, lembretes retomados e eventos sobrepostos/à meia-noite podem ser executados com `node --experimental-strip-types --test tests/push-reminders.test.mjs`.

## PWA

Manifesto, ícones SVG com tamanhos declarados de 192 e 512 e ícone maskable, cache offline do app shell e modo standalone estão incluídos. O app permite consultar e editar a agenda offline; a sincronização é retomada quando a conexão volta.

## Publicação e instalação

O workflow `.github/workflows/deploy-pages.yml` publica o app no GitHub Pages a cada atualização da branch `main`. Após a primeira execução verde do workflow, o endereço estável será:

`https://forjacultural-arch.github.io/minha-agenda/`

Abra esse endereço no aparelho e use **Adicionar à tela inicial** no navegador. A instalação pode ser feita agora para testar; para conta, sincronização entre aparelhos e push, configure antes o Supabase seguindo as etapas acima.
