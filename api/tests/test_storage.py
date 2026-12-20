import hashlib
import io
import unittest
from unittest.mock import patch

from api.app.assets import _matches_token, _token_hash
from api.app.storage import AssetTooLarge, inspect_stream, minio_client, put_asset, safe_filename


class FakeMinio:
    def __init__(self):
        self.bucket = None
        self.key = None
        self.payload = None
        self.options = None

    def put_object(self, bucket, key, data, **options):
        self.bucket, self.key = bucket, key
        self.payload = data.read()
        self.options = options


class StorageTests(unittest.TestCase):
    def test_minio_client_receives_both_server_side_credentials(self):
        with patch("api.app.storage.Minio") as minio_constructor:
            minio_client()
        self.assertTrue(minio_constructor.call_args.kwargs["access_key"])
        self.assertTrue(minio_constructor.call_args.kwargs["secret_key"])

    def test_filename_is_basename_and_control_characters_are_removed(self):
        self.assertEqual(safe_filename(r"C:\private\survey.tif"), "survey.tif")
        self.assertEqual(safe_filename("survey\x00.tif"), "survey.tif")
        self.assertEqual(safe_filename("../before.tiff"), "before.tiff")

    def test_hashes_upload_in_chunks_and_rewinds(self):
        payload = b"elevation-data" * 200_000
        stream = io.BytesIO(payload)
        size, digest = inspect_stream(stream, len(payload))
        self.assertEqual(size, len(payload))
        self.assertEqual(digest, hashlib.sha256(payload).hexdigest())
        self.assertEqual(stream.tell(), 0)

    def test_upload_limit_rejects_before_storage_and_rewinds(self):
        stream = io.BytesIO(b"12345")
        with self.assertRaises(AssetTooLarge):
            inspect_stream(stream, 4)
        self.assertEqual(stream.tell(), 0)

    def test_object_key_is_generated_and_upload_metadata_contains_hash(self):
        fake = FakeMinio()
        payload = b"geotiff-bytes"
        with patch("api.app.storage.minio_client", return_value=fake):
            stored = put_asset(io.BytesIO(payload), "../../survey.tif", "application/octet-stream", 1000)
        digest = hashlib.sha256(payload).hexdigest()
        self.assertEqual(fake.bucket, "khanij-assets")
        self.assertTrue(fake.key.startswith("raw/"))
        self.assertNotIn("..", fake.key)
        self.assertEqual(fake.payload, payload)
        self.assertEqual(fake.options["metadata"]["sha256"], digest)
        self.assertEqual(stored["sha256"], digest)
        self.assertEqual(stored["filename"], "survey.tif")

    def test_asset_capabilities_are_compared_as_hashes(self):
        capability = "one-time-secret-capability"
        stored_hash = _token_hash(capability)
        self.assertTrue(_matches_token(capability, stored_hash))
        self.assertFalse(_matches_token("wrong", stored_hash))
        self.assertFalse(_matches_token(None, stored_hash))

    def test_empty_or_non_tiff_uploads_are_rejected(self):
        with self.assertRaisesRegex(ValueError, "empty"):
            inspect_stream(io.BytesIO(b""), 100)
        with self.assertRaisesRegex(ValueError, "GeoTIFF"):
            put_asset(io.BytesIO(b"bytes"), "data.csv", "text/csv", 100)


if __name__ == "__main__":
    unittest.main()
