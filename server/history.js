'use strict';
// 대전 기록: JSON 파일에 저장하고 이름 기준으로 통계를 낸다. 통계 계산은 stats.js (브라우저와 공용).
const fs = require('fs');
const path = require('path');
const { computeStats, MAX_RECORDS } = require('./stats');

function createHistory(file) {
  let records = [];
  try {
    const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (Array.isArray(parsed)) records = parsed;
  } catch (err) {
    if (err.code !== 'ENOENT') console.error(`기록 파일을 읽지 못해 빈 기록으로 시작합니다: ${err.message}`);
  }

  function save() {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const tmp = `${file}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(records, null, 1));
    fs.renameSync(tmp, file); // 쓰는 도중 꺼져도 기존 파일이 깨지지 않도록
  }

  return {
    add(record) {
      records.push(record);
      if (records.length > MAX_RECORDS) records = records.slice(-MAX_RECORDS);
      try {
        save();
      } catch (err) {
        console.error(`기록 저장 실패: ${err.message}`);
      }
    },
    // 최신순
    recent(limit = 50) {
      return records.slice(-limit).reverse();
    },
    stats() {
      return computeStats(records);
    },
    count() {
      return records.length;
    },
  };
}

module.exports = { computeStats, createHistory, MAX_RECORDS };
