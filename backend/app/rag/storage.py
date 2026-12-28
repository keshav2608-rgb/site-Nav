"""Object keys come exclusively from database-generated identifiers."""

import os
from pathlib import Path
from uuid import UUID

MAX_BYTES = 8 * 1024**2


def object_io(document_id: str, command: str, data: bytes = b"") -> bytes:
    key = "documents/" + str(UUID(document_id))
    endpoint = os.getenv("S3_ENDPOINT")
    if endpoint:
        import boto3
        from botocore.config import Config

        if not endpoint.startswith("https://"):
            raise ValueError("S3 requires TLS")
        client = boto3.client(
            "s3",
            endpoint_url=endpoint,
            aws_access_key_id=os.environ["S3_ACCESS_KEY"],
            aws_secret_access_key=os.environ["S3_SECRET_KEY"],
            config=Config(connect_timeout=4, read_timeout=10, retries={"max_attempts": 1}),
        )
        options = {"Bucket": os.environ["S3_BUCKET"], "Key": key}
        if command == "read":
            with client.get_object(**options)["Body"] as stream:
                content = stream.read(MAX_BYTES + 1)
                if len(content) > MAX_BYTES:
                    raise ValueError()
                return content
        if command == "write":
            client.put_object(**options, Body=data, ContentType="application/octet-stream")
        elif command == "delete":
            client.delete_object(**options)
    else:
        path = Path(".local") / key
        if command == "write":
            path.parent.mkdir(exist_ok=True, parents=True, mode=0o700)
            with path.open("xb") as file:
                path.chmod(0o600)
                file.write(data)
        elif command == "read":
            return path.read_bytes()
        elif command == "delete":
            path.unlink(missing_ok=True)
    return b""
