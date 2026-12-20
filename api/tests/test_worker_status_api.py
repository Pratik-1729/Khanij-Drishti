import unittest
from datetime import datetime, timezone
from unittest.mock import patch

from api.app import main


class WorkerStatusRouteTests(unittest.TestCase):
    @patch("api.app.main.one")
    def test_status_reports_online_workers_and_activity(self, query):
        last_seen = datetime.now(timezone.utc)
        query.return_value = {"online_workers": 1, "live_processes": 1, "active_jobs": 1, "last_seen_at": last_seen}
        status = main.worker_status()
        self.assertEqual(status["status"], "online")
        self.assertEqual(status["online_workers"], 1)
        self.assertEqual(status["active_jobs"], 1)

    @patch("api.app.main.one", return_value={"online_workers": 0, "live_processes": 0, "active_jobs": 0, "last_seen_at": None})
    def test_status_reports_offline_when_no_fresh_heartbeat(self, query):
        status = main.worker_status()
        self.assertEqual(status["status"], "offline")
        self.assertEqual(status["online_workers"], 0)
        self.assertIsNone(status["last_seen_at"])


if __name__ == "__main__":
    unittest.main()
