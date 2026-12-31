"""One request per local socket. Only return content-addressed creation inputs."""
import hashlib
import json
import logging
import os
from pathlib import Path
import re
import sys

sys.path.insert(0, "/opt/petwins/runtime/creation-reference/lib")
logging.disable(logging.CRITICAL)
from qcloud_cos import CosConfig, CosS3Client

def serve():
    key = sys.stdin.buffer.readline(256)
    match = re.fullmatch(rb"creation-orchestrator/[0-9a-f]{64}/[0-9]{4}-[0-9a-f]{64}-([0-9a-f]{64})\.jpg\n", key)
    if not match:
        return
    credential = json.loads((Path(os.environ["CREDENTIALS_DIRECTORY"]) / "reference-cos").read_text())
    client = CosS3Client(CosConfig(Region="ap-guangzhou", SecretId=credential["id"], SecretKey=credential["secret"], Timeout=5))
    result = client.get_object(Bucket="petwins-prod-assets-1327508272", Key=key[:-1].decode("ascii"))
    data = result["Body"].get_raw_stream().read(2 * 1024 * 1024 + 1)
    if len(data) <= 2 * 1024 * 1024 and data.startswith(b"\xff\xd8\xff") and hashlib.sha256(data).hexdigest() == match[1].decode():
        sys.stdout.buffer.write(data)

if __name__ == "__main__":
    try:
        serve()
    except Exception:
        sys.exit(1)
