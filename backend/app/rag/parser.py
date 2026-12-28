"""Parser subprocess. Never include document contents or exceptions in logs."""

import json
import sys
from io import BytesIO
from zipfile import ZipFile


def extract(kind: str, data: bytes) -> list[str]:
    if kind == "txt":
        return [data.decode("utf-8-sig")]
    if kind == "pdf":
        from pypdf import PdfReader

        reader = PdfReader(BytesIO(data), strict=True)
        if reader.is_encrypted or len(reader.pages) > 120:
            raise ValueError()
        return [page.extract_text() for page in reader.pages]
    if kind != "docx":
        raise ValueError()
    with ZipFile(BytesIO(data)) as archive:
        entries = archive.infolist()
        if len(entries) > 500 or sum(x.file_size for x in entries) > 24 * 1024**2:
            raise ValueError()
        if any("vbaproject" in x.filename.lower() for x in entries):
            raise ValueError()
        from lxml import etree

        parser = etree.XMLParser(no_network=True, resolve_entities=False, load_dtd=False)
        body = etree.fromstring(archive.read("word/document.xml"), parser)
        if body.getroottree().docinfo.doctype:
            raise ValueError()
        return [" ".join(body.itertext())]


if __name__ == "__main__":
    if sys.platform.startswith("linux"):
        import resource

        resource.setrlimit(resource.RLIMIT_AS, (512 * 1024**2,) * 2)
        resource.setrlimit(resource.RLIMIT_CPU, (10, 10))
    pages = extract(sys.argv[1], sys.stdin.buffer.read())
    if sum(map(len, pages)) > 400000:
        raise ValueError()
    print(json.dumps(pages))
