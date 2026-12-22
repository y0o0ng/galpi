from datetime import date, datetime, time
import json
import re

TOSS = '토스뱅크 거래내역'
BANK = '가계부 내역'
SNAPSHOT = '뱅샐현황'
DATE = r'(\d{4})[-./]\s*(\d{1,2})[-./]\s*(\d{1,2})\.?'
COMMON = {'메모': 'memo'}
TOSS_FIELDS = {
    **COMMON, '거래일시': 'occurred_kst', '적요': 'description', '거래유형': 'transaction_type',
    '거래기관': 'institution', '상대계좌번호': 'counterparty_account',
    '거래금액': 'amount', '거래후잔액': 'balance',
}
BANK_FIELDS = {
    **COMMON, '날짜': 'occurred_kst', '시간': 'clock', '타입': 'transaction_type',
    '대분류': 'category', '소분류': 'subcategory', '내용': 'description',
    '금액': 'amount', '화폐': 'currency', '결제수단': 'payment_method',
}


def money(value):
    if value is None or value == '':
        return None
    if isinstance(value, float) and value.is_integer():
        value = int(value)
    text = str(value).strip()
    if not re.fullmatch(r'[+-]?(?:\d+|\d{1,3}(?:,\d{3})+)\s*원?', text):
        raise ValueError()
    amount = int(text.replace(',', '').rstrip('원'))
    if abs(amount) > 2**53 - 1:
        raise ValueError()
    return amount


def clock_text(value, fmt=''):
    if isinstance(value, time):
        if value.microsecond:
            return value.isoformat().rstrip('0')
        if not value.second and 's' not in fmt.lower():
            return value.strftime('%H:%M')
        return value.isoformat()
    match = re.fullmatch(r'(\d{1,2}):(\d{2})(?::(\d{2})(\.\d{1,6})?)?', str(value).strip())
    if not match:
        raise ValueError()
    hour, minute, second, fraction = match.groups()
    time(int(hour), int(minute), int(second or 0))
    return f'{int(hour):02}:{minute}' + (':' + second + (fraction or '') if second else '')


def timestamp(cell, clock):
    value = cell.value
    inline = None
    if isinstance(value, datetime):
        day = value.date()
        if value.time() != time() or re.search('[hs]', cell.number_format, re.I):
            inline = clock_text(value.time(), cell.number_format)
    elif isinstance(value, date):
        day = value
    else:
        match = re.fullmatch(DATE + r'(?:[ T]+(.+))?', str(value).strip())
        if not match:
            raise ValueError()
        day = date(*map(int, match.groups()[:3]))
        if match[4]:
            inline = clock_text(match[4])
    if clock is not None and clock.value not in (None, ''):
        if inline:
            raise ValueError()
        inline = clock_text(clock.value, clock.number_format)
    return day.isoformat() + ('T' + inline if inline else '')


class PeriodError(ValueError):
    pass


def metadata(lines, toss, mail=False):
    account = start = end = None
    for line in lines:
        if toss and (match := re.search(r'(?:계좌\s*번호|발급\s*대상\s*계좌|조회\s*계좌)\s*[:：]?\s*(.+)', line)):
            account = match[1].strip()
        if re.search(r'(조회|거래|발급)\s*기간', line):
            try:
                first, last = [date(*map(int, parts)).isoformat() for parts in re.findall(DATE, line)]
            except ValueError as error:
                raise PeriodError() from error
            if first > last or (mail and start and (start, end) != (first, last)):
                raise PeriodError()
            start, end = first, last
    if toss and not account:
        raise ValueError()
    if toss and not start:
        raise PeriodError()
    return dict(account=account, start=start, end=end)


def read_sheet(sheet, rows, fields=None):
    columns = None
    lines = []
    count = 0
    sheet.reset_dimensions()
    for number, cells in enumerate(sheet.iter_rows(), 1):
        values = [cell.value for cell in cells]
        if not any(v is not None for v in values):
            continue
        entry = dict(sheet=sheet.title, number=number, kind='snapshot',
                     raw=json.dumps(values, ensure_ascii=False, default=str))
        rows.append(entry)
        if fields is None:
            continue
        if columns is None:
            labels = [re.sub(r'\s+', '', str(v)) for v in values]
            # 토스 거래표의 계좌번호는 상단 발급 대상 계좌와 별개다.
            if fields is TOSS_FIELDS:
                labels = ['상대계좌번호' if label == '계좌번호' else label for label in labels]
            if fields.keys() <= set(labels):
                if any(labels.count(key) != 1 for key in fields):
                    raise ValueError()
                columns = {name: labels.index(key) for key, name in fields.items()}
                entry['kind'] = 'header'
            else:
                entry['kind'] = 'metadata'
                lines.append(' '.join(str(v) for v in values if v is not None))
            continue
        entry['kind'] = 'transaction'
        selected = {name: cells[i] if i < len(cells) else None for name, i in columns.items()}
        for key, cell in selected.items():
            if cell is not None and cell.data_type in ('e', 'f'):
                raise ValueError()
            value = cell.value if cell is not None else None
            if key in ('amount', 'balance'):
                entry[key] = money(value)
            elif key == 'occurred_kst':
                entry[key] = timestamp(cell, selected.get('clock'))
            elif key != 'clock' and value is not None:
                entry[key] = str(value)
        if fields is BANK_FIELDS and entry.get('currency') != 'KRW':
            raise ValueError()
        if entry['amount'] is None or not entry.get('transaction_type', '').strip():
            raise ValueError()
        count += 1
    if fields is not None and not count:
        raise ValueError()
    return lines


def parse(book, source, mail=False):
    rows = []
    if source == 'toss':
        lines = read_sheet(book[TOSS], rows, TOSS_FIELDS)
    else:
        lines = read_sheet(book[BANK], rows, BANK_FIELDS)
        if SNAPSHOT in book:
            read_sheet(book[SNAPSHOT], rows)
    return dict(rows=rows, **metadata(lines, source == 'toss', mail))
