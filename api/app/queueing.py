"""Versioned, durable RabbitMQ envelopes for asynchronous processing jobs."""
from __future__ import annotations

import json
import logging
from dataclasses import asdict, dataclass
from datetime import datetime, timezone
from uuid import UUID, uuid4

import pika

from .config import RABBITMQ_URL

logger = logging.getLogger(__name__)
SCHEMA_VERSION = 1
MAIN_EXCHANGE = "kd.jobs"
RETRY_EXCHANGE = "kd.jobs.retry"
DEAD_EXCHANGE = "kd.jobs.dead"
MAIN_QUEUE = "kd.jobs.main"
RETRY_QUEUE = "kd.jobs.retry.5s"
DEAD_QUEUE = "kd.jobs.dead"
ROUTING_KEY = "demo.noop"
SUPPORTED_JOB_TYPES = {"demo.noop", "terrain.compare", "terrain.mesh", "change.detect", "permits.verify", "lease.volume"}


@dataclass(frozen=True)
class JobEnvelope:
    schema_version: int
    message_id: str
    job_id: str
    job_type: str
    correlation_id: str
    submitted_at: str
    retry_count: int = 0

    @classmethod
    def create(cls, job_id: UUID, job_type: str) -> "JobEnvelope":
        return cls(
            schema_version=SCHEMA_VERSION,
            message_id=str(uuid4()),
            job_id=str(job_id),
            job_type=job_type,
            correlation_id=str(job_id),
            submitted_at=datetime.now(timezone.utc).isoformat(),
        )

    def encode(self) -> bytes:
        return json.dumps(asdict(self), separators=(",", ":"), sort_keys=True).encode("utf-8")

    @classmethod
    def decode(cls, body: bytes) -> "JobEnvelope":
        try:
            values = json.loads(body)
            if not isinstance(values, dict) or values.get("schema_version") != SCHEMA_VERSION:
                raise ValueError("Unsupported or malformed job envelope schema.")
            envelope = cls(**values)
            UUID(envelope.message_id)
            UUID(envelope.job_id)
            UUID(envelope.correlation_id)
            if not envelope.job_type or len(envelope.job_type) > 120 or envelope.retry_count < 0:
                raise ValueError("Invalid job envelope fields.")
            return envelope
        except (TypeError, KeyError, ValueError, json.JSONDecodeError) as exc:
            raise ValueError("Invalid job envelope.") from exc


def declare_topology(channel) -> None:
    """Declare durable exchanges and queues; retry messages return after a fixed delay."""
    channel.exchange_declare(exchange=MAIN_EXCHANGE, exchange_type="direct", durable=True)
    channel.exchange_declare(exchange=RETRY_EXCHANGE, exchange_type="direct", durable=True)
    channel.exchange_declare(exchange=DEAD_EXCHANGE, exchange_type="direct", durable=True)
    channel.queue_declare(queue=MAIN_QUEUE, durable=True, arguments={
        "x-dead-letter-exchange": DEAD_EXCHANGE,
        "x-dead-letter-routing-key": "dead",
    })
    channel.queue_bind(queue=MAIN_QUEUE, exchange=MAIN_EXCHANGE, routing_key=ROUTING_KEY)
    channel.queue_declare(queue=RETRY_QUEUE, durable=True, arguments={
        "x-message-ttl": 5000,
        "x-dead-letter-exchange": MAIN_EXCHANGE,
        "x-dead-letter-routing-key": ROUTING_KEY,
    })
    channel.queue_bind(queue=RETRY_QUEUE, exchange=RETRY_EXCHANGE, routing_key="retry")
    channel.queue_declare(queue=DEAD_QUEUE, durable=True)
    channel.queue_bind(queue=DEAD_QUEUE, exchange=DEAD_EXCHANGE, routing_key="dead")


def publish_envelope(envelope: JobEnvelope, destination: str = "main") -> None:
    """Publish a persistent envelope and wait for a broker confirm."""
    if envelope.job_type not in SUPPORTED_JOB_TYPES:
        raise ValueError(f"No queue route is registered for job type {envelope.job_type!r}.")
    parameters = pika.URLParameters(RABBITMQ_URL)
    parameters.connection_attempts = 3
    parameters.retry_delay = 0.5
    parameters.heartbeat = 30
    parameters.blocked_connection_timeout = 5
    connection = pika.BlockingConnection(parameters)
    try:
        channel = connection.channel()
        declare_topology(channel)
        channel.confirm_delivery()
        if destination == "retry":
            exchange, routing_key = RETRY_EXCHANGE, "retry"
        elif destination == "dead":
            exchange, routing_key = DEAD_EXCHANGE, "dead"
        elif destination == "main":
            exchange, routing_key = MAIN_EXCHANGE, ROUTING_KEY
        else:
            raise ValueError("Unknown job queue destination.")
        confirmed = channel.basic_publish(
            exchange=exchange,
            routing_key=routing_key,
            body=envelope.encode(),
            properties=pika.BasicProperties(
                content_type="application/json",
                delivery_mode=2,
                message_id=envelope.message_id,
                correlation_id=envelope.correlation_id,
                type=envelope.job_type,
                headers={"schema_version": envelope.schema_version, "retry_count": envelope.retry_count},
            ),
            mandatory=True,
        )
        if confirmed is False:
            raise RuntimeError("RabbitMQ did not confirm the job message.")
        logger.info("Published job message", extra={"job_id": envelope.job_id,
                    "message_id": envelope.message_id, "destination": destination,
                    "retry_count": envelope.retry_count})
    finally:
        if connection.is_open:
            connection.close()
