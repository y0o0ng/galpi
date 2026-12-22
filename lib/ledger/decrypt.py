import io
import json
import os
from pathlib import Path
import stat
import zipfile


def password(config, source):
    path = Path(config).resolve(strict=True)
    if path.is_relative_to(Path(__file__).resolve().parents[2]):
        raise ValueError()
    with path.open() as stream:
        info = os.fstat(stream.fileno())
        if not stat.S_ISREG(info.st_mode) or info.st_uid != os.getuid() or info.st_mode & 0o077:
            raise ValueError()
        value = json.load(stream)[source]
        if not isinstance(value, str) or not value:
            raise ValueError()
        return value


def workbook_bytes(source, file, config):
    return decrypt_bytes(source, Path(file).read_bytes(), config)[0]


def decrypt_bytes(source, data, config, mail=False):
    if zipfile.is_zipfile(io.BytesIO(data)):
        with zipfile.ZipFile(io.BytesIO(data)) as archive:
            if 'xl/workbook.xml' in archive.namelist():
                if mail:
                    raise ValueError()
                return data, None
        if source != 'banksalad':
            raise ValueError()
        import pyzipper
        with pyzipper.AESZipFile(io.BytesIO(data)) as archive:
            member, = [entry for entry in archive.infolist()
                       if entry.filename.lower().endswith('.xlsx')]
            if mail and (not member.flag_bits & 1 or member.file_size > 64 * 1024 * 1024):
                raise ValueError()
            return archive.read(member, pwd=password(config, source).encode()), member.filename
    if source != 'toss':
        raise ValueError()
    import msoffcrypto
    office = msoffcrypto.OfficeFile(io.BytesIO(data))
    office.load_key(password=password(config, source), verify_password=True)
    output = io.BytesIO()
    office.decrypt(output, verify_integrity=True)
    return output.getvalue(), None
