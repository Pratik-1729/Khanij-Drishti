import unittest
from uuid import uuid4

from api.app.queueing import JobEnvelope, SUPPORTED_JOB_TYPES


class JobEnvelopeTests(unittest.TestCase):
    def test_terrain_comparison_is_registered_for_async_processing(self):
        self.assertIn("terrain.compare", SUPPORTED_JOB_TYPES)
        envelope = JobEnvelope.create(uuid4(), "terrain.compare")
        self.assertEqual(JobEnvelope.decode(envelope.encode()).job_type, "terrain.compare")

    def test_envelope_round_trips_with_version_and_correlation(self):
        job_id = uuid4()
        envelope = JobEnvelope.create(job_id, "demo.noop")
        decoded = JobEnvelope.decode(envelope.encode())
        self.assertEqual(decoded.schema_version, 1)
        self.assertEqual(decoded.job_id, str(job_id))
        self.assertEqual(decoded.correlation_id, str(job_id))
        self.assertEqual(decoded.job_type, "demo.noop")

    def test_unsupported_envelope_version_is_rejected(self):
        body = (b'{"schema_version":2,"message_id":"00000000-0000-0000-0000-000000000001",'
                b'"job_id":"00000000-0000-0000-0000-000000000002",'
                b'"job_type":"demo.noop","correlation_id":"00000000-0000-0000-0000-000000000002",'
                b'"submitted_at":"2026-12-19T00:00:00+00:00","retry_count":0}')
        with self.assertRaisesRegex(ValueError, "Invalid job envelope"):
            JobEnvelope.decode(body)

    def test_invalid_uuid_is_rejected(self):
        body = (b'{"schema_version":1,"message_id":"bad","job_id":"bad",'
                b'"job_type":"demo.noop","correlation_id":"bad",'
                b'"submitted_at":"2026-12-19T00:00:00+00:00","retry_count":0}')
        with self.assertRaisesRegex(ValueError, "Invalid job envelope"):
            JobEnvelope.decode(body)


if __name__ == "__main__":
    unittest.main()
