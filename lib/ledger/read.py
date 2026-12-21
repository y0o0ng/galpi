import hashlib
import io
import json
import sys

from openpyxl import load_workbook
from decrypt import workbook_bytes
from parse_rows import parse


def main(source, file, config=None):
    data = workbook_bytes(source, file, config)
    book = load_workbook(io.BytesIO(data), read_only=True, keep_links=False)
    try:
        result = parse(book, source)
        result.update(source=source, digest=hashlib.sha256(data).hexdigest())
        json.dump(result, sys.stdout, ensure_ascii=False)
    finally:
        book.close()


if __name__ == '__main__':
    try:
        main(*sys.argv[1:])
    except Exception:
        sys.exit(1)
