"""Bounded attributes only. Never record request bodies, query strings or credentials."""

import json
import logging
import os
from time import monotonic
from uuid import uuid4

from fastapi import FastAPI, Request
from opentelemetry import trace

logger = logging.getLogger("sitenav")
logger.setLevel(logging.INFO)
if not logger.handlers:
    logger.addHandler(logging.StreamHandler())
    logger.propagate = False


def configure(service: str):
    if os.getenv("OTEL_EXPORTER_OTLP_ENDPOINT"):
        from opentelemetry.exporter.otlp.proto.http.trace_exporter import OTLPSpanExporter
        from opentelemetry.sdk.resources import Resource
        from opentelemetry.sdk.trace import TracerProvider
        from opentelemetry.sdk.trace.export import BatchSpanProcessor

        provider = TracerProvider(resource=Resource.create({"service.name": service}))
        provider.add_span_processor(BatchSpanProcessor(OTLPSpanExporter()))
        trace.set_tracer_provider(provider)
    return trace.get_tracer(service)


def install(app: FastAPI):
    tracer = configure("sitenav-api")

    @app.middleware("http")
    async def record(request: Request, call_next):
        start = monotonic()
        correlation = str(uuid4())
        status = 500
        with tracer.start_as_current_span("http", record_exception=False) as span:
            try:
                response = await call_next(request)
                status = response.status_code
                response.headers["X-Request-ID"] = correlation
                response.headers["Cache-Control"] = "no-store"
                response.headers["X-Content-Type-Options"] = "nosniff"
                return response
            finally:
                fields = dict(
                    request_id=correlation,
                    route=getattr(request.scope.get("route"), "path", "unknown"),
                    status=status,
                    latency_ms=round((monotonic() - start) * 1000),
                )
                span.set_attributes(fields)
                logger.info(json.dumps(fields))
