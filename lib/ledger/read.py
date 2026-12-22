import hashlib
import io
import json
import sys

from openpyxl import load_workbook
from decrypt import decrypt_bytes, workbook_bytes
from parse_rows import PeriodError, parse


def main(source, file, config=None):
    member = None
    if file == '--mail-stdin':
        data, member = decrypt_bytes(source, sys.stdin.buffer.read(), config, mail=True)
    else:
        data = workbook_bytes(source, file, config)
    book = load_workbook(io.BytesIO(data), read_only=True, keep_links=False)
    try:
        result = parse(book, source, mail=file == '--mail-stdin')
        result.update(source=source, digest=hashlib.sha256(data).hexdigest())
        if member is not None:
            result['member'] = member
        json.dump(result, sys.stdout, ensure_ascii=False)
    finally:
        book.close()


if __name__ == '__main__':
    try:
        main(*sys.argv[1:])
    except PeriodError:
        sys.exit(3)
    except Exception:
        sys.exit(1)
