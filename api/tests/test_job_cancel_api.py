import unittest
from unittest.mock import patch
from uuid import uuid4

from fastapi import HTTPException

from api.app import main


class CancelJobRouteTests(unittest.TestCase):
    def test_active_job_returns_cooperative_cancel_request(self):
        job_id = uuid4()
        with patch.object(main.asset_store, "request_job_cancellation", return_value="cancel_requested") as cancel:
            response = main.cancel_job(job_id, "capability")
        cancel.assert_called_once_with(job_id, "capability")
        self.assertEqual(response["status"], "cancel_requested")

    def test_non_cancellable_job_returns_conflict(self):
        with patch.object(main.asset_store, "request_job_cancellation",
                          side_effect=ValueError("Job is complete.")):
            with self.assertRaises(HTTPException) as raised:
                main.cancel_job(uuid4(), "capability")
        self.assertEqual(raised.exception.status_code, 409)

    def test_invalid_capability_is_unauthorized(self):
        with patch.object(main.asset_store, "request_job_cancellation",
                          side_effect=PermissionError("A valid job access token is required.")):
            with self.assertRaises(HTTPException) as raised:
                main.cancel_job(uuid4(), "wrong")
        self.assertEqual(raised.exception.status_code, 401)


if __name__ == "__main__":
    unittest.main()
