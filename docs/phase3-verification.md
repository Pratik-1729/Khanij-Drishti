# Phase 3 Compose verification

Run this checklist after pulling the Phase 3 branch changes. It exercises the no-op worker paths and both terrain job types without modifying operational sample records.

## Start and baseline status

```sh
docker compose up --build -d
docker compose ps
```

Wait for `api`, `web`, `rabbitmq`, and `worker` to be healthy/running. In **Terrain Analysis → Background worker**, the status should read **online** and show at least one consumer.

## Queue, retry, dead letter, and manual retry

1. Click **Run queue check**. Expect `complete`, attempt `1/3`.
2. Click **Test retry**. Expect the simulated first failure, then `complete` at attempt `2/3`.
3. Click **Test dead letter**. Expect terminal `failed` at attempt `3/3`. In RabbitMQ Management (`http://localhost:15672`, credentials from `.env`), confirm a message is present in `kd.jobs.dead`.
4. Click **Retry failed job**. The attempt count resets and the same deliberate failure runs to `failed`/`3/3` again.

## Cooperative cancellation

1. Click **Test cancellation**. The demo intentionally runs for about 12 seconds.
2. While it reports `processing`, click **Cancel job**. Expect cancellation to be requested, then terminal `cancelled`; no result should be created.

A terrain raster operation checks cancellation at safe boundaries. If cancellation arrives while Rasterio is inside one operation, it is acknowledged after that operation returns and before the derived result is made available.

## Single and paired terrain jobs

1. Select **Single DEM mesh**, choose a GeoTIFF, and run it. Expect `202 Accepted`, progress polling, worker log `Terrain mesh completed`, then result retrieval and a rendered surface.
2. Select **Compare two DEMs**, choose the before/after GeoTIFFs, and run it. Expect `202 Accepted`, worker log `Terrain comparison completed`, then the comparison grid and metrics.
3. Confirm only the worker result route returns the derived JSON and that source assets remain visible in the uploaded-source list.

## API restart and worker recovery with queued work

1. Stop the worker: `docker compose stop worker`.
2. Submit a terrain job and leave it queued.
3. Restart the API: `docker compose restart api`. The job record and RabbitMQ message must remain.
4. Start the worker: `docker compose start worker`. The job should be claimed and complete. If the browser polling was interrupted by API restart, use **Refresh job status**.
5. For an in-flight worker restart, click **Test cancellation** but do not cancel it; stop the worker while it runs, then start it again. The worker should defer the redelivery while the prior lease is fresh, reclaim the stale job after the heartbeat lease expires (up to about 60 seconds), and complete it once. The deterministic result key prevents a second derived object for the same job.

## Outage indicators

1. Stop RabbitMQ: `docker compose stop rabbitmq`. The worker status should change to **offline** and say it cannot reach RabbitMQ. A new queue submission should show the queue-unavailable error rather than silently report success.
2. Start RabbitMQ: `docker compose start rabbitmq`. Wait for the worker to reconnect; the UI should return to **online** and queued work should resume.

Useful logs:

```sh
docker compose logs --since=15m api worker rabbitmq
```

The Nginx messages about buffering large multipart uploads or JSON responses to temporary files are expected for these multi-megabyte terrain payloads; judge success by the API status/result responses and worker completion logs.
