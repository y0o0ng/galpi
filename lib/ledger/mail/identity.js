'use strict';

const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');

const senders = { toss: 'no.reply@mail.tossbank.com', banksalad: 'export-noreply@banksalad.com' };
const dateRange = /^(\d{4}-\d{2}-\d{2})~(\d{4}-\d{2}-\d{2})\.zip$/u;

function loadConfig(file = path.join(os.homedir(), '.config/galpi/ledger.json')) {
  const location = fs.realpathSync(file);
  const relative = path.relative(path.resolve(__dirname, '../../..'), location);
  if (!relative.startsWith('..' + path.sep)) throw new Error('LEDGER_MAIL_CONFIG');
  const fd = fs.openSync(location, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
  try {
    const info = fs.fstatSync(fd);
    if (!info.isFile() || info.uid !== process.getuid() || (info.mode & 0o077)) throw new Error('LEDGER_MAIL_CONFIG');
    const { accountId, username, from } = JSON.parse(fs.readFileSync(fd, 'utf8')).mail;
    if (!Number.isSafeInteger(accountId) || accountId <= 0 || typeof username !== 'string'
        || !username.trim() || !validDay(from)) throw new Error('LEDGER_MAIL_CONFIG');
    return { accountId, username, from, file: location };
  } finally {
    fs.closeSync(fd);
  }
}

function validDay(day) {
  return typeof day === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(day) && Number.isFinite(Date.parse(day))
    && new Date(day).toISOString().slice(0, 10) === day;
}

function matchesSubject(source, subject, username) {
  if (source === 'toss') return subject === '[토스뱅크] 요청하신 거래내역 엑셀파일을 보내드립니다.';
  const prefix = username + '님의 뱅크샐러드 엑셀 내보내기 데이터 ';
  if (!username || !subject?.startsWith(prefix)) return false;
  const stamp = subject.slice(prefix.length);
  return /^\(\d{4}-\d{2}-\d{2} (?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d\)$/.test(stamp)
    && validDay(stamp.slice(1, 11));
}

function identify(sender, subject, filename, username) {
  if (sender === senders.toss && matchesSubject('toss', subject)
      && filename === '토스뱅크_거래내역.xlsx') return { source: 'toss' };
  const filePrefix = username + '님_';
  if (sender !== senders.banksalad || !matchesSubject('banksalad', subject, username)
      || !filename?.startsWith(filePrefix)) return null;
  const range = dateRange.exec(filename.slice(filePrefix.length));
  return range ? { source: 'banksalad', issued: subject.slice(-20, -1).replace(' ', 'T'), start: range[1], end: range[2] } : null;
}

function excludeFromAnalysis(config, accountId, provider, mail) {
  if (provider !== 'naver' || (config && config.accountId !== accountId)) return false;
  // Keep these exports out of AI even when collection is off or config is unavailable.
  const name = config?.username ?? mail.subject?.split('님의 뱅크샐러드 엑셀 내보내기 데이터 (')[0];
  return mail.attachments.some(a => identify(mail.from?.address, mail.subject, a.filename, name));
}

module.exports = { senders, loadConfig, validDay, matchesSubject, identify, excludeFromAnalysis };
