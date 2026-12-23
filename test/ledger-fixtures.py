from datetime import date, datetime, time
import io
import json
from pathlib import Path
import secrets
import sys

from msoffcrypto.format.ooxml import OOXMLFile
from openpyxl import Workbook
import pyzipper

root = Path(sys.argv[1])
secret = secrets.token_hex()
(root / 'keys.json').write_text(json.dumps(dict(toss=secret, banksalad=secret)))
(root / 'keys.json').chmod(0o600)
book = Workbook()
sheet = book.active
sheet.title = '토스뱅크 거래내역'
sheet.append(['계좌번호', '000-001'])
sheet.append(['조회 기간', '2025.01.01 ~ 2025.01.31'])
sheet.append([])
sheet.append(['거래 일시', '적요', '거래 유형', '거래 기관', '상대 계좌번호', '거래 금액', '거래 후 잔액', '메모'])
for _ in range(2):
    sheet.append([datetime(2025, 1, 8, 9, 1, 2), '가상', '출금', '예제', '001', '-1,000', None, '같은 행'])
sheet.append(['2025-01-09 10:30', '입금', '입금', None, None, 2000, 0])
data = io.BytesIO()
book.save(data)
(root / 'toss.xlsx').write_bytes(data.getvalue())
data.seek(0)
with (root / 'encrypted.xlsx').open('wb') as out:
    OOXMLFile(data).encrypt(secret, out)
sheet['E4'] = '계좌번호'
book.save(root / 'short-header.xlsx')
sheet.append(['2025-01-10', None, '기타', None, None, 2.5])
book.save(root / 'invalid.xlsx')
book = Workbook()
sheet = book.active
sheet.title = '가계부 내역'
sheet.append(['날짜', '시간', '타입', '대분류', '소분류', '내용', '금액', '화폐', '결제수단', '메모'])
for clock in [None, time(10, 30), '11:30:00']:
    sheet.append([date(2025, 1, 5), clock, '지출', '식사', '점심', '가상', 1200, 'KRW', '예제', '테스트'])
sheet['B3'].number_format = 'hh:mm'
book.create_sheet('뱅샐현황').append(['예제', None, 123, '=C1'])
book.save(root / 'bank.xlsx')
with pyzipper.AESZipFile(root / 'bank.zip', 'w', encryption=pyzipper.WZ_AES) as archive:
    archive.setpassword(secret.encode())
    archive.write(root / 'bank.xlsx', 'folder/data.xlsx')
for currency, name in [(None, 'missing'), ('USD', 'foreign')]:
    sheet['H4'] = currency
    book.save(root / f'{name}.xlsx')
with pyzipper.AESZipFile(root / 'statement.zip', 'w', encryption=pyzipper.WZ_AES) as archive:
    archive.setpassword(secret.encode())
    archive.write(root / 'bank.xlsx', '2025-01-01~2025-01-31.xlsx')

sheet['H4'] = 'KRW'
snapshot = book['뱅샐현황']
snapshot.append(['3.재무현황'])
snapshot.append(['자산', None, None, '부채'])
snapshot.append(['항목', '상품명', '금액', '항목', '상품명', '금액'])
snapshot.append(['예금', '예제', 0.1, '대출', '예제', 0])
snapshot.append([None, '예제', 0.2])
snapshot.append(['총자산', None, '=SUM(C5:C6)', '총부채', None, 0])
snapshot.append(['5.투자현황'])
snapshot.append(['투자상품종류', '금융사', '상품명', '투자원금', '평가금액', '수익률'])
snapshot.append(['주식', '예제', '예제', 1, 2, 1])
book.save(root / 'assets.xlsx')
for name, period in [('assets', '2025-01-01~2025-01-31'), ('partial', '2025-01-01~2025-01-10')]:
    with pyzipper.AESZipFile(root / f'{name}.zip', 'w', encryption=pyzipper.WZ_AES) as archive:
        archive.setpassword(secret.encode())
        archive.write(root / 'assets.xlsx', period + '.xlsx')
