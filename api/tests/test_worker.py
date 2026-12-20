import unittest
from types import SimpleNamespace
from unittest.mock import patch
from uuid import uuid4

import pika

from api.app import worker
from api.app.queueing import DEAD_EXCHANGE, JobEnvelope


class FakeChannel:
    def __init__(self):
        self.published = []
        self.acked = []
        self.nacked = []

    def basic_publish(self, **kwargs):
        self.published.append(kwargs)
        return True

    def basic_ack(self, **kwargs):
        self.acked.append(kwargs)

    def basic_nack(self, **kwargs):
        self.nacked.append(kwargs)


class WorkerHandlingTests(unittest.TestCase):
    @patch("api.app.worker.get_job_control_state", return_value={"requested": True, "timed_out": False})
    def test_cooperative_cancel_raises_worker_signal(self, control_state):
        with self.assertRaises(worker.JobCancelled):
            worker.check_cancelled(str(uuid4()))
        control_state.assert_called_once()

    @patch("api.app.worker.get_job_control_state", return_value={"requested": False, "timed_out": True})
    def test_execution_deadline_raises_timeout_signal(self, control_state):
        with self.assertRaises(worker.JobTimedOut):
            worker.check_cancelled(str(uuid4()))
        control_state.assert_called_once()

    def setUp(self):
        self.job_id = uuid4()
        self.envelope = JobEnvelope.create(self.job_id, "demo.noop")
        self.body = self.envelope.encode()
        self.message = pika.BasicProperties(message_id=self.envelope.message_id,
                                            correlation_id=self.envelope.correlation_id)
        self.method = SimpleNamespace(delivery_tag=17)
        self.channel = FakeChannel()

    @patch("api.app.worker.get_job_state", return_value="complete")
    @patch("api.app.worker.claim_job", return_value=None)
    def test_duplicate_delivery_is_acked_without_running_job(self, claim, state):
        with patch("api.app.worker.run_demo_job") as run:
            worker.on_message(self.channel, self.method, self.message, self.body)
        claim.assert_called_once_with(str(self.job_id), "demo.noop")
        state.assert_called_once_with(str(self.job_id))
        run.assert_not_called()
        self.assertEqual(self.channel.acked, [{"delivery_tag": 17}])

    @patch("api.app.worker.publish_envelope")
    @patch("api.app.worker.get_job_state", return_value="processing")
    @patch("api.app.worker.claim_job", return_value=None)
    def test_redelivered_active_job_is_deferred_not_acked_lost(self, claim, state, publish):
        worker.on_message(self.channel, self.method, self.message, self.body)
        claim.assert_called_once_with(str(self.job_id), "demo.noop")
        state.assert_called_once_with(str(self.job_id))
        publish.assert_called_once()
        self.assertEqual(publish.call_args.kwargs["destination"], "retry")
        self.assertEqual(self.channel.acked, [{"delivery_tag": 17}])

    @patch("api.app.worker.assets.finish_job")
    @patch("api.app.worker.update_progress")
    @patch("api.app.worker.claim_job")
    def test_permanent_failure_is_dead_lettered_after_max_attempts(self, claim, progress, finish):
        claim.return_value = {
            "attempt_count": 3, "max_attempts": 3,
            "parameters": {"simulate_permanent_failure": True},
        }
        with patch("api.app.worker.time.sleep"), patch("api.app.worker.record_worker_heartbeat"), \
             patch("api.app.worker.get_job_control_state", return_value={"requested": False, "timed_out": False}):
            worker.on_message(self.channel, self.method, self.message, self.body)

        self.assertEqual(len(self.channel.published), 1)
        self.assertEqual(self.channel.published[0]["exchange"], DEAD_EXCHANGE)
        self.assertEqual(self.channel.published[0]["routing_key"], "dead")
        finish.assert_called_once()
        self.assertEqual(finish.call_args.args[1:4], ("failed", 100, {}))
        self.assertEqual(finish.call_args.args[4], "max_attempts_exceeded")
        self.assertEqual(self.channel.acked, [{"delivery_tag": 17}])
        self.assertEqual(self.channel.nacked, [])


if __name__ == "__main__":
    unittest.main()
