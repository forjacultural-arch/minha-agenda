create extension if not exists pg_cron with schema pg_catalog;
create extension if not exists pg_net with schema extensions;

select cron.unschedule(jobid)
from cron.job
where jobname = 'minha-agenda-push-minute';

select cron.schedule(
  'minha-agenda-push-minute',
  '* * * * *',
  $job$
    select net.http_post(
      url := (
        select decrypted_secret
        from vault.decrypted_secrets
        where name = 'minha_agenda_function_url'
      ),
      headers := jsonb_build_object(
        'Content-Type', 'application/json',
        'x-cron-secret', (
          select decrypted_secret
          from vault.decrypted_secrets
          where name = 'minha_agenda_cron_secret'
        )
      ),
      body := '{}'::jsonb
    );
  $job$
);

select cron.unschedule(jobid)
from cron.job
where jobname = 'minha-agenda-push-cleanup';

select cron.schedule(
  'minha-agenda-push-cleanup',
  '17 3 * * *',
  $job$
    delete from public.push_deliveries
    where created_at < now() - interval '30 days';
  $job$
);
