import unittest
from unittest.mock import patch
from uuid import uuid4

from fastapi import HTTPException

from api.app import main


class RetryJobRouteTests(unittest.TestCase):
    def test_retry_queues_job_with_capability_authorized_type(self):
        job_id = uuid4()
        with patch.object(main.asset_store, "reset_failed_job_for_retry", return_value="terrain.mesh") as reset, \
             patch.object(main, "publish_envelope") as publish:
            response = main.retry_failed_job(job_id, "secret-capability")

        reset.assert_called_once_with(job_id, "secret-capability")
        self.assertEqual(publish.call_args.args[0].job_type, "terrain.mesh")
        self.assertEqual(response["status"], "queued")

    def test_retry_preserves_capability_and_maps_non_failed_to_conflict(self):
        job_id = uuid4()
        with patch.object(main.asset_store, "reset_failed_job_for_retry",
                          side_effect=ValueError("Only failed jobs can be retried.")):
            with self.assertRaises(HTTPException) as raised:
                main.retry_failed_job(job_id, "secret-capability")
        self.assertEqual(raised.exception.status_code, 409)

    def test_retry_queue_outage_returns_service_unavailable(self):
        job_id = uuid4()
        with patch.object(main.asset_store, "reset_failed_job_for_retry", return_value="demo.noop"), \
             patch.object(main, "publish_envelope", side_effect=RuntimeError("broker down")), \
             patch.object(main.asset_store, "finish_job") as finish:
            with self.assertRaises(HTTPException) as raised:
                main.retry_failed_job(job_id, "secret-capability")
        self.assertEqual(raised.exception.status_code, 503)
        finish.assert_called_once()


if __name__ == "__main__":
    unittest.main()
