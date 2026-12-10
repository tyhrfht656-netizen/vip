import fs from "fs";
import http from "http";
import path from "path";

const LON = "LON";
const NHO = "NHO";

const WINGO_STATE_URL = "https://draw.ar-lottery01.com/WinGo/WinGo_30S.json?ts={ts}";
const WINGO_HISTORY_URL =
  "https://draw.ar-lottery01.com/WinGo/WinGo_30S/GetHistoryIssuePage.json?pageNo={pageNo}&pageSize={pageSize}&ts={ts}";

const STATE_FILE = process.env.WINGO_STATE_FILE || path.resolve("./wingo_learner_state.json");
const PORT = Number(process.env.PORT || 5000);

// ==============================================================================
// QUẢN LÝ TRẠNG THÁI LƯU TRỮ (LỊCH SỬ & TRỌNG SỐ TỰ HỌC)
// ==============================================================================
function createDefaultMethods() {
  return {
    roads56: { w: 1.0, wins: 0, total: 0 },
    singleRhythm: { w: 1.0, wins: 0, total: 0 },
    chainStruct: { w: 1.0, wins: 0, total: 0 },
    markov: { w: 1.0, wins: 0, total: 0 },
    momentum: { w: 1.0, wins: 0, total: 0 },
    meanRev: { w: 1.0, wins: 0, total: 0 },
    ngram: { w: 1.0, wins: 0, total: 0 },
    bigEye: { w: 1.0, wins: 0, total: 0 },
  };
}

function createDefaultState() {
  return {
    settled_history: [],
    eval_history: [],
    last_seen_settled_key: "",
    active_prediction: null,
    learner: {
      roads: {},
      chains: {},
      methods: createDefaultMethods(),
      lossStreak: 0,
    },
  };
}

function loadState() {
  try {
    if (fs.existsSync(STATE_FILE)) {
      const raw = fs.readFileSync(STATE_FILE, "utf-8");
      const data = JSON.parse(raw);
      if (data && typeof data === "object") {
        const base = createDefaultState();
        Object.assign(base, data);
        const learner = base.learner && typeof base.learner === "object" ? base.learner : {};
        learner.methods = Object.assign(createDefaultMethods(), learner.methods || {});
        learner.roads = learner.roads || {};
        learner.chains = learner.chains || {};
        learner.lossStreak = Number(learner.lossStreak || 0);
        base.learner = learner;
        return base;
      }
    }
  } catch (_) {
    // Bỏ qua lỗi đọc file trạng thái
  }
  return createDefaultState();
}

function saveState(state) {
  try {
    fs.writeFileSync(STATE_FILE, JSON.stringify(state, null, 2), "utf-8");
  } catch (_) {
    // Bỏ qua lỗi ghi file trạng thái
  }
}

let APP_STATE = loadState();

// ==============================================================================
// TIỆN ÍCH CHUỖI & KHỐI NHỊP (LỚN / NHỎ)
// ==============================================================================
function encodeBlocks(seq) {
  if (!Array.isArray(seq) || seq.length === 0) return [];
  const blocks = [];
  let curSide = seq[0];
  let curLen = 1;
  for (let i = 1; i < seq.length; i++) {
    if (seq[i] === curSide) {
      curLen += 1;
    } else {
      blocks.push([curSide, curLen]);
      curSide = seq[i];
      curLen = 1;
    }
  }
  blocks.push([curSide, curLen]);
  return blocks;
}

function opp(side) {
  return side === LON ? NHO : LON;
}

function vi(side) {
  if (side === LON) return "Lớn";
  if (side === NHO) return "Nhỏ";
  return "Chờ";
}

function shortCode(side) {
  return side === LON ? "L" : "N";
}

function lastLens(bl, n) {
  return bl.slice(-n).map((b) => b[1]);
}

function arrEq(a, b) {
  if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

function calcSequenceEntropy(seq) {
  if (seq.length < 4) return 0.5;
  const win = seq.slice(-16);
  const pL = win.filter((x) => x === LON).length / win.length;
  const pN = 1.0 - pL;
  let h = 0.0;
  if (pL > 0) h -= pL * Math.log2(pL);
  if (pN > 0) h -= pN * Math.log2(pN);
  return Math.max(0.0, Math.min(1.0, h));
}

// ==============================================================================
// PHÂN TÍCH TỪNG NHỊP CẦU (SINGLE ROAD RHYTHM ENGINE)
// ==============================================================================
function analyzeSingleRoadRhythm(seq, blocks) {
  if (!seq.length || !blocks.length) {
    return {
      rhythmCode: "Chờ nhịp",
      phaseLabel: "Chờ mở nhịp",
      group: "balanced",
      side: LON,
      pLon: 0.5,
      conf: 0.5,
    };
  }

  const [curSide, curLen] = blocks[blocks.length - 1];
  const prev1Len = blocks.length >= 2 ? blocks[blocks.length - 2][1] : null;
  const prev2Len = blocks.length >= 3 ? blocks[blocks.length - 3][1] : null;

  let sameLenContinue = 0;
  let sameLenBreak = 0;
  for (let i = 0; i < blocks.length - 1; i++) {
    if (blocks[i][1] === curLen) {
      const nextBlock = blocks[i + 1];
      if (curLen === 1) {
        if (nextBlock[1] === 1) sameLenContinue += 1;
        else sameLenBreak += 1;
      } else {
        if (blocks[i][1] > curLen) sameLenContinue += 1;
        else sameLenBreak += 1;
      }
    }
  }

  let rhythmCode = `Nhịp ${curLen}`;
  let phaseLabel = `Tay ${curLen}`;
  let group = "balanced";
  let side = curSide;
  let strength = 0.56;

  if (curLen === 1) {
    if (prev1Len === 1) {
      rhythmCode = "Nhịp 1-1 Đảo";
      phaseLabel = prev2Len === 1 ? "Khung 1-1 bền" : "Vào nhịp 1-1";
      group = "chop";
      side = opp(curSide);
      strength = prev2Len === 1 ? 0.625 : 0.595;
    } else if (prev1Len === 2) {
      rhythmCode = "Nhịp Mở Đôi (2->1)";
      phaseLabel = "Chờ khóa đôi 2-2";
      group = "pattern";
      side = curSide;
      strength = 0.605;
    } else if (prev1Len !== null && prev1Len >= 3) {
      rhythmCode = "Nhịp Xả Sau Gãy";
      phaseLabel = `Sau nhịp ${prev1Len}`;
      group = "chop";
      side = opp(curSide);
      strength = 0.585;
    } else {
      rhythmCode = "Nhịp Đơn Tay 1";
      phaseLabel = "Mở nhịp đơn";
      group = "chop";
      side = opp(curSide);
      strength = 0.57;
    }
  } else if (curLen === 2) {
    if (prev1Len === 2) {
      rhythmCode = "Nhịp Đôi Chạm Đỉnh (2-2)";
      phaseLabel = "Chuẩn bị cắt đôi";
      group = "chop";
      side = opp(curSide);
      strength = 0.61;
    } else if (prev1Len === 1) {
      rhythmCode = "Nhịp Nâng Lên 2 (1->2)";
      phaseLabel = "Nhịp bước 2";
      group = "pattern";
      side = prev2Len === 2 ? opp(curSide) : curSide;
      strength = 0.585;
    } else {
      rhythmCode = "Nhịp Đôi Khởi Bệt";
      phaseLabel = "Tay 2/3 bệt";
      group = "trend";
      side = curSide;
      strength = 0.595;
    }
  } else if (curLen === 3) {
    rhythmCode = "Bệt 3 Tay";
    phaseLabel = "Chớm bệt 3 đẹp";
    group = "trend";
    side = curSide;
    strength = 0.62;
  } else if (curLen === 4) {
    rhythmCode = "Bệt 4 Tay";
    phaseLabel = "Khung bệt 4 tay";
    group = "trend";
    side = curSide;
    strength = 0.63;
  } else if (curLen >= 5 && curLen <= 6) {
    rhythmCode = `Bệt ${curLen} Tay (Khung 4-6)`;
    phaseLabel = `Duy trì nhịp ${curLen}`;
    group = "trend";
    side = curSide;
    strength = curLen === 5 ? 0.62 : 0.60;
  } else if (curLen >= 7 && curLen <= 9) {
    rhythmCode = `Khuôn Bệt ${curLen} Tay (4-7)`;
    phaseLabel = "Vùng bệt sâu";
    group = "trend";
    side = curSide;
    strength = 0.585;
  } else {
    rhythmCode = `Nhịp Đỉnh Rồng (${curLen} tay)`;
    phaseLabel = "Canh bẻ đỉnh";
    group = "chop";
    side = opp(curSide);
    strength = 0.595;
  }

  const totalSample = sameLenContinue + sameLenBreak;
  if (totalSample >= 3) {
    const contRate = sameLenContinue / totalSample;
    if (contRate >= 0.66) {
      side = curSide;
      strength = Math.min(0.68, strength + 0.025);
      phaseLabel += ` • Nối ${Math.round(contRate * 100)}%`;
    } else if (contRate <= 0.34) {
      side = opp(curSide);
      strength = Math.min(0.68, strength + 0.025);
      phaseLabel += ` • Bẻ ${Math.round((1 - contRate) * 100)}%`;
    }
  }

  return {
    rhythmCode,
    phaseLabel,
    group,
    side,
    pLon: side === LON ? strength : 1.0 - strength,
    conf: strength,
  };
}

// ==============================================================================
// PHÂN TÍCH TỪNG DẠNG CHUỖI NHỊP (CHAIN STRUCTURE ENGINE)
// ==============================================================================
function analyzeChainStructures(seq, blocks, learnerChains) {
  if (seq.length < 4 || !blocks.length) {
    return {
      chainKey: "chain_init",
      chainName: "Chuỗi Khởi Tạo",
      rhythmSummary: "Chờ đủ chuỗi",
      group: "balanced",
      side: LON,
      pLon: 0.5,
      conf: 0.5,
      entropy: 0.5,
    };
  }

  const [lastSide, streakLen] = blocks[blocks.length - 1];
  const entropy = calcSequenceEntropy(seq);
  const win16 = seq.slice(-16);
  let switches = 0;
  for (let i = 1; i < win16.length; i++) {
    if (win16[i] !== win16[i - 1]) switches += 1;
  }
  const chopRatio = switches / Math.max(1, win16.length - 1);
  const recentBlocks = blocks.slice(-6);
  const avgBlockLen = recentBlocks.reduce((acc, b) => acc + b[1], 0) / Math.max(1, recentBlocks.length);

  const candidates = [];

  if (streakLen >= 3 || (avgBlockLen >= 2.6 && chopRatio <= 0.42)) {
    const isOverextended = streakLen >= 10;
    const side = isOverextended ? opp(lastSide) : lastSide;
    const conf = isOverextended ? 0.59 : Math.min(0.66, 0.58 + Math.min(0.06, streakLen * 0.01));
    const cName = streakLen === 3 ? "Chuỗi Bệt 3 Tay" : streakLen === 4 ? "Chuỗi Bệt 4 Tay" : "Chuỗi Bệt";
    candidates.push({
      chainKey: "chain_bet",
      chainName: cName,
      rhythmSummary: isOverextended ? `Bệt dài ${streakLen} -> Bẻ` : `Bệt ${streakLen} tay (${vi(lastSide)})`,
      group: isOverextended ? "chop" : "trend",
      side,
      conf,
      score: streakLen >= 3 ? 1.35 : 1.05,
    });
  }

  const onesInLast5 = blocks.slice(-5).filter((b) => b[1] === 1).length;
  if (chopRatio >= 0.68 || onesInLast5 >= 4) {
    const isLongChop = blocks.length >= 7 && blocks.slice(-7).every((b) => b[1] === 1);
    const side = isLongChop ? lastSide : opp(lastSide);
    const conf = isLongChop ? 0.575 : Math.min(0.65, 0.58 + chopRatio * 0.06);
    candidates.push({
      chainKey: "chain_chop_11",
      chainName: "Chuỗi Đảo 1-1",
      rhythmSummary: isLongChop ? "1-1 dài >=7 -> Đảo" : `Đảo 1-1 (${Math.round(chopRatio * 100)}%)`,
      group: isLongChop ? "trend" : "chop",
      side,
      conf,
      score: onesInLast5 >= 4 ? 1.32 : 1.05,
    });
  }

  const twosInLast4 = blocks.slice(-4).filter((b) => b[1] === 2).length;
  if (twosInLast4 >= 2 || (blocks.length >= 2 && blocks[blocks.length - 2][1] === 2 && streakLen <= 2)) {
    const side = streakLen === 1 ? lastSide : opp(lastSide);
    candidates.push({
      chainKey: "chain_pair_22",
      chainName: "Chuỗi Đôi 2-2",
      rhythmSummary: streakLen === 1 ? "Nối cặp đôi 2-2" : "Cắt cặp đôi 2-2",
      group: "pattern",
      side,
      conf: 0.605,
      score: twosInLast4 >= 2 ? 1.28 : 1.02,
    });
  }

  if (blocks.length >= 3) {
    const l3 = lastLens(blocks, 3);
    const skewPatterns = [
      [1, 2, 1],
      [2, 1, 2],
      [1, 3, 1],
      [3, 1, 3],
      [1, 2, 2],
      [2, 2, 1],
    ];
    if (skewPatterns.some((p) => arrEq(l3, p))) {
      const side = arrEq(l3, [2, 2, 1]) ? lastSide : opp(lastSide);
      candidates.push({
        chainKey: "chain_skew",
        chainName: "Chuỗi Nhịp Lệch",
        rhythmSummary: `Nhịp ${l3.join("-")}`,
        group: "pattern",
        side,
        conf: 0.595,
        score: 1.18,
      });
    }

    const ascending = l3[0] < l3[1] && l3[1] <= l3[2];
    const descending = l3[0] > l3[1] && l3[1] > l3[2];
    if (ascending || descending) {
      const side = ascending ? lastSide : opp(lastSide);
      candidates.push({
        chainKey: "chain_wave",
        chainName: ascending ? "Chuỗi Bậc Thang" : "Chuỗi Sóng Lùi",
        rhythmSummary: `Dải ${l3.join("-")}`,
        group: ascending ? "trend" : "chop",
        side,
        conf: 0.585,
        score: 1.12,
      });
    }
  }

  if (blocks.length >= 4) {
    const l4 = lastLens(blocks, 4);
    if (l4[0] === l4[3] && l4[1] === l4[2]) {
      candidates.push({
        chainKey: "chain_mirror",
        chainName: "Khuôn Gương Đối Xứng",
        rhythmSummary: `Khuôn ${l4.join("-")}`,
        group: "pattern",
        side: opp(lastSide),
        conf: 0.595,
        score: 1.16,
      });
    }
  }

  if (seq.length >= 6 && arrEq(seq.slice(-3), seq.slice(-6, -3))) {
    candidates.push({
      chainKey: "chain_cycle",
      chainName: "Chuỗi Lặp Chu Kỳ",
      rhythmSummary: "Lặp chu kỳ 3 tay",
      group: "pattern",
      side: seq[seq.length - 3],
      conf: 0.59,
      score: 1.14,
    });
  }

  if (!candidates.length) {
    const tail8 = seq.slice(-8);
    const l8 = tail8.filter((x) => x === LON).length;
    const isChaotic = entropy >= 0.92 && chopRatio >= 0.45 && chopRatio <= 0.65;
    const domSide = isChaotic ? opp(lastSide) : l8 === 4 ? lastSide : l8 > 4 ? LON : NHO;
    return {
      chainKey: isChaotic ? "chain_chaotic" : "chain_mixed",
      chainName: isChaotic ? "Cầu Loạn Biến Động" : "Chuỗi Hỗn Hợp",
      rhythmSummary: isChaotic ? `Loạn nhịp (H=${entropy.toFixed(2)})` : `Biên ${l8}/8 Lớn`,
      group: isChaotic ? "chop" : "balanced",
      side: domSide,
      pLon: domSide === LON ? 0.565 : 0.435,
      conf: 0.565,
      entropy,
    };
  }

  let best = candidates[0];
  let bestVal = -1.0;
  for (const c of candidates) {
    const cMem = learnerChains?.[c.chainKey];
    const cMult =
      cMem && cMem.total > 0 ? Math.max(0.65, Math.min(1.5, 0.75 + (cMem.wins / cMem.total) * 0.75)) : 1.0;
    const val = c.score * c.conf * cMult;
    if (val > bestVal) {
      bestVal = val;
      best = c;
    }
  }

  const noisePenalty = entropy > 0.96 ? 0.015 : 0.0;
  const finalConf = Math.max(0.53, best.conf - noisePenalty);

  return {
    chainKey: best.chainKey,
    chainName: best.chainName,
    rhythmSummary: best.rhythmSummary,
    group: best.group,
    side: best.side,
    pLon: best.side === LON ? finalConf : 1.0 - finalConf,
    conf: finalConf,
    entropy,
  };
}

// ==============================================================================
// KHO 56 MẪU CẦU TOÀN DIỆN
// ==============================================================================
function matchR11(seq) {
  if (seq.length < 6) return false;
  const s = seq.slice(-6);
  let sw = 0;
  for (let i = 1; i < s.length; i++) {
    if (s[i] !== s[i - 1]) sw += 1;
  }
  return sw >= 4;
}

function matchR49(seq) {
  if (seq.length < 7) return false;
  const pat = seq.slice(-3);
  for (let i = 0; i <= seq.length - 7; i++) {
    if (arrEq(seq.slice(i, i + 3), pat)) return true;
  }
  return false;
}

function nextR49(seq) {
  const pat = seq.slice(-3);
  let vL = 0;
  let vN = 0;
  for (let i = 0; i <= seq.length - 4; i++) {
    if (arrEq(seq.slice(i, i + 3), pat)) {
      if (seq[i + 3] === LON) vL += 1;
      else vN += 1;
    }
  }
  if (vL === vN) return opp(seq[seq.length - 1]);
  return vL > vN ? LON : NHO;
}

function matchR50(seq) {
  if (seq.length < 9) return false;
  const pat = seq.slice(-4);
  for (let i = 0; i <= seq.length - 9; i++) {
    if (arrEq(seq.slice(i, i + 4), pat)) return true;
  }
  return false;
}

function nextR50(seq) {
  const pat = seq.slice(-4);
  let vL = 0;
  let vN = 0;
  for (let i = 0; i <= seq.length - 5; i++) {
    if (arrEq(seq.slice(i, i + 4), pat)) {
      if (seq[i + 4] === LON) vL += 1;
      else vN += 1;
    }
  }
  if (vL === vN) return opp(seq[seq.length - 1]);
  return vL > vN ? LON : NHO;
}

function matchR55(seq, bl) {
  if (seq.length < 8 || bl.length < 4) return false;
  const h = calcSequenceEntropy(seq);
  const l4 = lastLens(bl, 4);
  return h >= 0.9 && !arrEq(l4, [1, 1, 1, 1]) && l4.some((x) => x >= 2);
}

const ALL_56_ROADS = [
  { id: "r01_bet_2_to_3", code: "Bệt Khởi 2->3", group: "trend", weight: 0.22, base_strength: 0.59,
    match: (s, bl) => bl.length >= 2 && bl[bl.length - 1][1] === 2 && bl[bl.length - 2][1] !== 2, next_side: (s) => s[s.length - 1] },
  { id: "r02_bet_3_tay", code: "Bệt 3 Tay Chuẩn", group: "trend", weight: 0.28, base_strength: 0.62,
    match: (s, bl) => bl.length >= 1 && bl[bl.length - 1][1] === 3, next_side: (s) => s[s.length - 1] },
  { id: "r02b_bet_4_tay", code: "Bệt 4 Tay Chuẩn", group: "trend", weight: 0.30, base_strength: 0.63,
    match: (s, bl) => bl.length >= 1 && bl[bl.length - 1][1] === 4, next_side: (s) => s[s.length - 1] },
  { id: "r02c_bet_4_6_tay", code: "Bệt 4-6 Tay Nối Nhịp", group: "trend", weight: 0.27, base_strength: 0.615,
    match: (s, bl) => bl.length >= 1 && bl[bl.length - 1][1] >= 4 && bl[bl.length - 1][1] <= 6, next_side: (s) => s[s.length - 1] },
  { id: "r03_bet_6", code: "Bệt Sâu Tay 6", group: "trend", weight: 0.22, base_strength: 0.595,
    match: (s, bl) => bl.length >= 1 && bl[bl.length - 1][1] === 6, next_side: (s) => s[s.length - 1] },
  { id: "r04_bet_7", code: "Khuôn Bệt Tay 7", group: "trend", weight: 0.21, base_strength: 0.59,
    match: (s, bl) => bl.length >= 1 && bl[bl.length - 1][1] === 7, next_side: (s) => s[s.length - 1] },
  { id: "r05_bet_8_9", code: "Bệt Rồng 8-9", group: "trend", weight: 0.18, base_strength: 0.575,
    match: (s, bl) => bl.length >= 1 && (bl[bl.length - 1][1] === 8 || bl[bl.length - 1][1] === 9), next_side: (s) => s[s.length - 1] },
  { id: "r06_be_bet_10plus", code: "Bẻ Đỉnh Rồng >=10", group: "chop", weight: 0.20, base_strength: 0.59,
    match: (s, bl) => bl.length >= 1 && bl[bl.length - 1][1] >= 10, next_side: (s) => opp(s[s.length - 1]) },
  { id: "r07_bet_kep_doi", code: "Bệt Song Hành", group: "trend", weight: 0.21, base_strength: 0.59,
    match: (s, bl) => bl.length >= 3 && bl[bl.length - 3][1] >= 4 && bl[bl.length - 2][1] === 1 && bl[bl.length - 1][1] >= 2, next_side: (s) => s[s.length - 1] },
  { id: "r08_dao_11_3", code: "Cầu 1-1 (3 nhịp)", group: "chop", weight: 0.25, base_strength: 0.605,
    match: (s, bl) => bl.length >= 3 && bl.slice(-3).every((b) => b[1] === 1), next_side: (s) => opp(s[s.length - 1]) },
  { id: "r09_dao_11_5", code: "Cầu 1-1 Dài >=5", group: "chop", weight: 0.28, base_strength: 0.625,
    match: (s, bl) => bl.length >= 5 && bl.slice(-5).every((b) => b[1] === 1), next_side: (s) => opp(s[s.length - 1]) },
  { id: "r10_be_11_sau_7", code: "Bẻ 1-1 Sau 7 Nhịp", group: "trend", weight: 0.17, base_strength: 0.57,
    match: (s, bl) => bl.length >= 7 && bl.slice(-7).every((b) => b[1] === 1), next_side: (s) => s[s.length - 1] },
  { id: "r11_dao_don_6", code: "Đảo Dồn 6 Phiên", group: "chop", weight: 0.19, base_strength: 0.575,
    match: (s) => matchR11(s), next_side: (s) => opp(s[s.length - 1]) },
  { id: "r12_doi_22_open", code: "Cầu 2-2 (Nối Đôi)", group: "pattern", weight: 0.25, base_strength: 0.605,
    match: (s, bl) => bl.length >= 2 && bl[bl.length - 2][1] === 2 && bl[bl.length - 1][1] === 1, next_side: (s) => s[s.length - 1] },
  { id: "r13_doi_22_cut", code: "Cầu 2-2 (Cắt Đôi)", group: "pattern", weight: 0.25, base_strength: 0.605,
    match: (s, bl) => bl.length >= 2 && bl[bl.length - 2][1] === 2 && bl[bl.length - 1][1] === 2, next_side: (s) => opp(s[s.length - 1]) },
  { id: "r14_doi_222", code: "Cầu 2-2-2 Chuẩn", group: "pattern", weight: 0.27, base_strength: 0.62,
    match: (s, bl) => bl.length >= 3 && arrEq(lastLens(bl, 3), [2, 2, 1]), next_side: (s) => s[s.length - 1] },
  { id: "r15_ba_33", code: "Cầu Nhịp 3-3", group: "trend", weight: 0.22, base_strength: 0.59,
    match: (s, bl) => bl.length >= 2 && bl[bl.length - 2][1] === 3 && [1, 2, 3].includes(bl[bl.length - 1][1]),
    next_side: (s, bl) => (bl[bl.length - 1][1] < 3 ? s[s.length - 1] : opp(s[s.length - 1])) },
  { id: "r16_bon_44", code: "Cầu Nhịp 4-4", group: "trend", weight: 0.20, base_strength: 0.585,
    match: (s, bl) => bl.length >= 2 && bl[bl.length - 2][1] === 4 && [2, 3, 4].includes(bl[bl.length - 1][1]),
    next_side: (s, bl) => (bl[bl.length - 1][1] < 4 ? s[s.length - 1] : opp(s[s.length - 1])) },
  { id: "r17_nam_55", code: "Cầu Nhịp 5-5", group: "trend", weight: 0.18, base_strength: 0.58,
    match: (s, bl) => bl.length >= 2 && bl[bl.length - 2][1] === 5 && [3, 4, 5].includes(bl[bl.length - 1][1]),
    next_side: (s, bl) => (bl[bl.length - 1][1] < 5 ? s[s.length - 1] : opp(s[s.length - 1])) },
  { id: "r18_nhip_12_12", code: "Cầu Nhịp 1-2-1-2", group: "pattern", weight: 0.24, base_strength: 0.60,
    match: (s, bl) => bl.length >= 3 && (arrEq(lastLens(bl, 3), [1, 2, 1]) || arrEq(lastLens(bl, 3), [2, 1, 2])),
    next_side: (s, bl) => (arrEq(lastLens(bl, 3), [1, 2, 1]) ? s[s.length - 1] : opp(s[s.length - 1])) },
  { id: "r19_nhip_21_21", code: "Cầu Nhịp 2-1-2-1", group: "pattern", weight: 0.23, base_strength: 0.595,
    match: (s, bl) => bl.length >= 4 && (arrEq(lastLens(bl, 4), [2, 1, 2, 1]) || arrEq(lastLens(bl, 4), [1, 2, 1, 2])),
    next_side: (s, bl) => (arrEq(lastLens(bl, 4), [2, 1, 2, 1]) ? s[s.length - 1] : opp(s[s.length - 1])) },
  { id: "r20_nhip_13_13", code: "Cầu Nhịp 1-3-1-3", group: "pattern", weight: 0.21, base_strength: 0.59,
    match: (s, bl) => bl.length >= 3 && (arrEq(lastLens(bl, 3), [1, 3, 1]) || arrEq(lastLens(bl, 3), [3, 1, 3])),
    next_side: (s, bl) => (arrEq(lastLens(bl, 3), [1, 3, 1]) ? s[s.length - 1] : opp(s[s.length - 1])) },
  { id: "r21_nhip_31_31", code: "Cầu Nhịp 3-1-3-1", group: "pattern", weight: 0.20, base_strength: 0.585,
    match: (s, bl) => bl.length >= 4 && (arrEq(lastLens(bl, 4), [3, 1, 3, 1]) || arrEq(lastLens(bl, 4), [3, 1, 3, 2])),
    next_side: (s, bl) => (arrEq(lastLens(bl, 4), [3, 1, 3, 1]) ? opp(s[s.length - 1]) : s[s.length - 1]) },
  { id: "r22_nhip_14_14", code: "Cầu Nhịp 1-4-1-4", group: "pattern", weight: 0.18, base_strength: 0.575,
    match: (s, bl) => bl.length >= 3 && (arrEq(lastLens(bl, 3), [1, 4, 1]) || arrEq(lastLens(bl, 3), [4, 1, 4])),
    next_side: (s, bl) => (arrEq(lastLens(bl, 3), [1, 4, 1]) ? s[s.length - 1] : opp(s[s.length - 1])) },
  { id: "r23_nhip_23_23", code: "Cầu Nhịp 2-3-2-3", group: "pattern", weight: 0.20, base_strength: 0.585,
    match: (s, bl) => bl.length >= 3 && (arrEq(lastLens(bl, 3), [2, 3, 2]) || arrEq(lastLens(bl, 3), [3, 2, 3])),
    next_side: (s, bl) => (arrEq(lastLens(bl, 3), [2, 3, 2]) ? s[s.length - 1] : opp(s[s.length - 1])) },
  { id: "r24_nhip_24_24", code: "Cầu Nhịp 2-4-2-4", group: "pattern", weight: 0.17, base_strength: 0.57,
    match: (s, bl) => bl.length >= 3 && (arrEq(lastLens(bl, 3), [2, 4, 2]) || arrEq(lastLens(bl, 3), [4, 2, 4])),
    next_side: (s, bl) => (arrEq(lastLens(bl, 3), [2, 4, 2]) ? s[s.length - 1] : opp(s[s.length - 1])) },
  { id: "r25_mirror_121", code: "Gương Ngắn 1-2-1", group: "chop", weight: 0.20, base_strength: 0.585,
    match: (s, bl) => bl.length >= 3 && arrEq(lastLens(bl, 3), [1, 2, 1]), next_side: (s) => opp(s[s.length - 1]) },
  { id: "r26_mirror_212", code: "Gương Ngắn 2-1-2", group: "chop", weight: 0.20, base_strength: 0.585,
    match: (s, bl) => bl.length >= 3 && arrEq(lastLens(bl, 3), [2, 1, 2]), next_side: (s) => opp(s[s.length - 1]) },
  { id: "r27_mirror_131", code: "Chóp Gương 1-3-1", group: "chop", weight: 0.18, base_strength: 0.575,
    match: (s, bl) => bl.length >= 3 && arrEq(lastLens(bl, 3), [1, 3, 1]), next_side: (s) => opp(s[s.length - 1]) },
  { id: "r28_mirror_313", code: "Gương Dài 3-1-3", group: "chop", weight: 0.18, base_strength: 0.575,
    match: (s, bl) => bl.length >= 3 && arrEq(lastLens(bl, 3), [3, 1, 3]), next_side: (s) => opp(s[s.length - 1]) },
  { id: "r29_mirror_1221", code: "Khuôn 4 Khối 1-2-2-1", group: "pattern", weight: 0.20, base_strength: 0.585,
    match: (s, bl) => bl.length >= 4 && arrEq(lastLens(bl, 4), [1, 2, 2, 1]), next_side: (s) => opp(s[s.length - 1]) },
  { id: "r30_mirror_2112", code: "Khuôn 4 Khối 2-1-1-2", group: "pattern", weight: 0.20, base_strength: 0.585,
    match: (s, bl) => bl.length >= 4 && arrEq(lastLens(bl, 4), [2, 1, 1, 2]), next_side: (s) => opp(s[s.length - 1]) },
  { id: "r31_mirror_1331", code: "Khuôn 4 Khối 1-3-3-1", group: "pattern", weight: 0.18, base_strength: 0.575,
    match: (s, bl) => bl.length >= 4 && arrEq(lastLens(bl, 4), [1, 3, 3, 1]), next_side: (s) => opp(s[s.length - 1]) },
  { id: "r32_mirror_3223", code: "Khuôn 4 Khối 3-2-2-3", group: "pattern", weight: 0.18, base_strength: 0.575,
    match: (s, bl) => bl.length >= 4 && arrEq(lastLens(bl, 4), [3, 2, 2, 3]), next_side: (s) => opp(s[s.length - 1]) },
  { id: "r33_step_up_123", code: "Bậc Thang Tiến 1-2-3", group: "trend", weight: 0.21, base_strength: 0.59,
    match: (s, bl) => bl.length >= 3 && (arrEq(lastLens(bl, 3), [1, 2, 2]) || arrEq(lastLens(bl, 3), [1, 2, 3])),
    next_side: (s, bl) => (arrEq(lastLens(bl, 3), [1, 2, 2]) ? s[s.length - 1] : opp(s[s.length - 1])) },
  { id: "r34_step_down_321", code: "Bậc Thang Lùi 3-2-1", group: "chop", weight: 0.19, base_strength: 0.58,
    match: (s, bl) => bl.length >= 3 && (arrEq(lastLens(bl, 3), [3, 2, 1]) || arrEq(lastLens(bl, 3), [4, 3, 2]) || arrEq(lastLens(bl, 3), [4, 2, 1])),
    next_side: (s) => opp(s[s.length - 1]) },
  { id: "r35_wave_1234", code: "Khuôn Sóng 4: 1-2-3-4", group: "trend", weight: 0.20, base_strength: 0.585,
    match: (s, bl) => bl.length >= 4 && (arrEq(lastLens(bl, 4), [1, 2, 3, 3]) || arrEq(lastLens(bl, 4), [1, 2, 3, 4])),
    next_side: (s, bl) => (arrEq(lastLens(bl, 4), [1, 2, 3, 3]) ? s[s.length - 1] : opp(s[s.length - 1])) },
  { id: "r36_wave_4321", code: "Khuôn Sóng 4: 4-3-2-1", group: "chop", weight: 0.18, base_strength: 0.575,
    match: (s, bl) => bl.length >= 4 && arrEq(lastLens(bl, 4), [4, 3, 2, 1]), next_side: (s) => opp(s[s.length - 1]) },
  { id: "r37_pyramid_12321", code: "Khuôn 5 Nhịp 1-2-3-2-1", group: "chop", weight: 0.19, base_strength: 0.58,
    match: (s, bl) => bl.length >= 5 && arrEq(lastLens(bl, 5), [1, 2, 3, 2, 1]), next_side: (s) => opp(s[s.length - 1]) },
  { id: "r37b_khuon_4_7_tay", code: "Khuôn Dài 4-7 Tay", group: "pattern", weight: 0.21, base_strength: 0.59,
    match: (s, bl) => bl.length >= 4 && bl.slice(-4).every((b) => b[1] >= 1 && b[1] <= 7) && bl.slice(-4).reduce((a, b) => a + b[1], 0) >= 7,
    next_side: (s, bl) => (bl[bl.length - 1][1] >= 4 ? opp(s[s.length - 1]) : s[s.length - 1]) },
  { id: "r38_kep_211", code: "Cầu Kép 2-1-1", group: "chop", weight: 0.18, base_strength: 0.575,
    match: (s, bl) => bl.length >= 3 && arrEq(lastLens(bl, 3), [2, 1, 1]), next_side: (s) => opp(s[s.length - 1]) },
  { id: "r39_kep_112", code: "Cầu Kép 1-1-2", group: "pattern", weight: 0.18, base_strength: 0.575,
    match: (s, bl) => bl.length >= 3 && arrEq(lastLens(bl, 3), [1, 1, 2]), next_side: (s) => opp(s[s.length - 1]) },
  { id: "r40_kep_122", code: "Cầu Kép 1-2-2", group: "pattern", weight: 0.18, base_strength: 0.575,
    match: (s, bl) => bl.length >= 3 && arrEq(lastLens(bl, 3), [1, 2, 2]), next_side: (s) => opp(s[s.length - 1]) },
  { id: "r41_gay_213_312", code: "Cầu Gãy 2-1-3 / 3-1-2", group: "pattern", weight: 0.18, base_strength: 0.575,
    match: (s, bl) => bl.length >= 3 && (arrEq(lastLens(bl, 3), [2, 1, 3]) || arrEq(lastLens(bl, 3), [3, 1, 2])),
    next_side: (s, bl) => (arrEq(lastLens(bl, 3), [2, 1, 3]) ? opp(s[s.length - 1]) : s[s.length - 1]) },
  { id: "r42_kep_141_242", code: "Cầu Kẹp 1-4-1 / 2-4-2", group: "pattern", weight: 0.17, base_strength: 0.57,
    match: (s, bl) => bl.length >= 3 && (arrEq(lastLens(bl, 3), [1, 4, 1]) || arrEq(lastLens(bl, 3), [2, 4, 2])), next_side: (s) => opp(s[s.length - 1]) },
  { id: "r43_kep_132_231", code: "Cầu Kẹp 1-3-2 / 2-3-1", group: "pattern", weight: 0.17, base_strength: 0.57,
    match: (s, bl) => bl.length >= 3 && (arrEq(lastLens(bl, 3), [1, 3, 2]) || arrEq(lastLens(bl, 3), [2, 3, 1])),
    next_side: (s, bl) => (arrEq(lastLens(bl, 3), [1, 3, 2]) ? opp(s[s.length - 1]) : s[s.length - 1]) },
  { id: "r44_rebound_break3", code: "Hồi Nhịp Sau Gãy >=3", group: "chop", weight: 0.19, base_strength: 0.58,
    match: (s, bl) => bl.length >= 2 && bl[bl.length - 2][1] >= 3 && bl[bl.length - 1][1] === 1, next_side: (s) => opp(s[s.length - 1]) },
  { id: "r45_double_after_break4", code: "Trả Đôi Sau Bệt >=4", group: "pattern", weight: 0.18, base_strength: 0.575,
    match: (s, bl) => bl.length >= 3 && bl[bl.length - 3][1] >= 4 && bl[bl.length - 2][1] === 1 && bl[bl.length - 1][1] === 1, next_side: (s) => s[s.length - 1] },
  { id: "r46_bal_6", code: "Cân Cửa 6 Phiên", group: "balance", weight: 0.16, base_strength: 0.565,
    match: (s) => s.length >= 6 && Math.abs(s.slice(-6).filter((x) => x === LON).length - 3) >= 2,
    next_side: (s) => (s.slice(-6).filter((x) => x === LON).length > 3 ? NHO : LON) },
  { id: "r47_bal_10", code: "Cân Cửa 10 Phiên", group: "balance", weight: 0.17, base_strength: 0.565,
    match: (s) => s.length >= 10 && Math.abs(s.slice(-10).filter((x) => x === LON).length - 5) >= 2,
    next_side: (s) => (s.slice(-10).filter((x) => x === LON).length > 5 ? NHO : LON) },
  { id: "r48_bal_16", code: "Cân Cửa 16 Phiên", group: "balance", weight: 0.16, base_strength: 0.56,
    match: (s) => s.length >= 16 && Math.abs(s.slice(-16).filter((x) => x === LON).length - 8) >= 3,
    next_side: (s) => (s.slice(-16).filter((x) => x === LON).length > 8 ? NHO : LON) },
  { id: "r49_echo_3", code: "Vọng Chuỗi 3 Tay", group: "pattern", weight: 0.19, base_strength: 0.58,
    match: (s) => matchR49(s), next_side: (s) => nextR49(s) },
  { id: "r50_echo_4", code: "Vọng Chuỗi 4 Tay", group: "pattern", weight: 0.21, base_strength: 0.59,
    match: (s) => matchR50(s), next_side: (s) => nextR50(s) },
  { id: "r51_cycle_period3", code: "Chu Kỳ Lặp 3 Phiên", group: "pattern", weight: 0.18, base_strength: 0.575,
    match: (s) => s.length >= 6 && arrEq(s.slice(-3), s.slice(-6, -3)), next_side: (s) => s[s.length - 3] },
  { id: "r52_cycle_period4", code: "Chu Kỳ Lặp 4 Phiên", group: "pattern", weight: 0.19, base_strength: 0.58,
    match: (s) => s.length >= 8 && arrEq(s.slice(-4), s.slice(-8, -4)), next_side: (s) => s[s.length - 4] },
  { id: "r53_anti_cycle_period3", code: "Đảo Chu Kỳ 3 Phiên", group: "chop", weight: 0.16, base_strength: 0.565,
    match: (s) => s.length >= 6 && [0, 1, 2].every((i) => s[s.length - 3 + i] === opp(s[s.length - 6 + i])),
    next_side: (s) => opp(s[s.length - 3]) },
  { id: "r54_block_echo_3", code: "Lặp Khối Nhịp 3 Cột", group: "pattern", weight: 0.20, base_strength: 0.585,
    match: (s, bl) => bl.length >= 6 && arrEq(lastLens(bl, 3), bl.slice(-6, -3).map((b) => b[1])),
    next_side: (s, bl) => (bl[bl.length - 1][1] < bl[bl.length - 3][1] ? s[s.length - 1] : opp(s[s.length - 1])) },
  { id: "r55_cau_loan_phat_nhiet", code: "Cầu Loạn Phản Nhịp", group: "chop", weight: 0.18, base_strength: 0.575,
    match: (s, bl) => matchR55(s, bl), next_side: (s) => opp(s[s.length - 1]) },
];

// ==============================================================================
// CÁC ENGINE THỐNG KÊ BỔ TRỢ
// ==============================================================================
function multiOrderMarkovEngine(seq) {
  if (seq.length < 6) return { pLon: 0.5, side: LON, conf: 0.5, text: "Chờ >=6 tay" };
  let weightedLon = 0.0;
  let totalOrderWeight = 0.0;

  for (const order of [1, 2, 3]) {
    if (seq.length <= order + 2) continue;
    const pat = seq.slice(-order);
    let lCount = 0.0;
    let nCount = 0.0;
    const start = Math.max(0, seq.length - 250);
    for (let i = start; i < seq.length - order; i++) {
      if (arrEq(seq.slice(i, i + order), pat)) {
        const recency = 0.6 + 0.4 * ((i - start) / Math.max(1, seq.length - start));
        if (seq[i + order] === LON) lCount += recency;
        else nCount += recency;
      }
    }
    const s = lCount + nCount;
    if (s > 0) {
      const pOrderLon = (lCount + 1.0) / (s + 2.0);
      const orderW = order === 1 ? 0.25 : order === 2 ? 0.35 : 0.4;
      weightedLon += pOrderLon * orderW;
      totalOrderWeight += orderW;
    }
  }

  const pLon = totalOrderWeight > 0 ? weightedLon / totalOrderWeight : 0.5;
  const side = pLon >= 0.5 ? LON : NHO;
  const conf = Math.max(pLon, 1.0 - pLon);
  return { pLon, side, conf, text: `${vi(side)} ${Math.round(conf * 100)}%` };
}

function emaRsiMomentumEngine(seq) {
  if (seq.length < 5) return { pLon: 0.5, side: LON, conf: 0.5 };
  const vals = seq.slice(-30).map((x) => (x === LON ? 1.0 : 0.0));
  let emaFast = vals[0];
  let emaSlow = vals[0];
  const alphaFast = 2.0 / 5.0;
  const alphaSlow = 2.0 / 11.0;
  for (let i = 1; i < vals.length; i++) {
    emaFast = vals[i] * alphaFast + emaFast * (1.0 - alphaFast);
    emaSlow = vals[i] * alphaSlow + emaSlow * (1.0 - alphaSlow);
  }
  const recent10 = vals.slice(-10);
  const rsiLon = recent10.reduce((a, b) => a + b, 0) / recent10.length;
  let pLon = 0.5 + (emaFast - emaSlow) * 0.45;
  if (rsiLon >= 0.85) pLon -= 0.08;
  else if (rsiLon <= 0.15) pLon += 0.08;
  pLon = Math.max(0.32, Math.min(0.68, pLon));
  const side = pLon >= 0.5 ? LON : NHO;
  return { pLon, side, conf: Math.max(pLon, 1.0 - pLon) };
}

function zscoreMeanReversionEngine(seq) {
  if (seq.length < 8) return { pLon: 0.5, side: LON, conf: 0.5 };
  const win = seq.slice(-20);
  const n = win.length;
  const lonCnt = win.filter((x) => x === LON).length;
  const mean = n * 0.5;
  const std = Math.sqrt(n * 0.25);
  const z = std > 0 ? (lonCnt - mean) / std : 0.0;
  const pLon = Math.abs(z) >= 1.25 ? 0.5 - Math.tanh(z * 0.55) * 0.18 : 0.5 + Math.tanh(z * 0.3) * 0.06;
  const side = pLon >= 0.5 ? LON : NHO;
  return { pLon, side, conf: Math.max(pLon, 1.0 - pLon) };
}

function ngramHistoryEngine(seq) {
  if (seq.length < 10) return { pLon: 0.5, side: LON, conf: 0.5, total: 0 };
  let vL = 0.0;
  let vN = 0.0;
  let total = 0;
  for (const length of [5, 4]) {
    if (seq.length <= length + 2) continue;
    const target = seq.slice(-length);
    const w = length === 5 ? 1.6 : 1.0;
    for (let i = 0; i <= seq.length - length - 1; i++) {
      if (arrEq(seq.slice(i, i + length), target)) {
        total += 1;
        if (seq[i + length] === LON) vL += w;
        else vN += w;
      }
    }
  }
  if (total === 0) return { pLon: 0.5, side: LON, conf: 0.5, total: 0 };
  const pLon = (vL + 0.8) / (vL + vN + 1.6);
  const side = pLon >= 0.5 ? LON : NHO;
  return { pLon, side, conf: Math.max(pLon, 1.0 - pLon), total };
}

function bigEyeDerivedEngine(blocks) {
  if (blocks.length < 3) {
    const lastSide = blocks.length ? blocks[blocks.length - 1][0] : LON;
    return { pLon: 0.5, side: lastSide, conf: 0.5 };
  }
  const [cSide, cLen] = blocks[blocks.length - 1];
  const p1Len = blocks[blocks.length - 2][1];
  const p2Len = blocks[blocks.length - 3][1];
  let side = cSide;
  let strength = 0.56;
  if (cLen < p2Len) {
    side = cSide;
    strength = 0.585;
  } else if (cLen === p2Len && p1Len === p2Len) {
    side = opp(cSide);
    strength = 0.58;
  } else {
    side = cLen >= 3 ? cSide : opp(cSide);
    strength = 0.56;
  }
  return { pLon: side === LON ? strength : 1.0 - strength, side, conf: strength };
}

function evaluateAllRoads(seq, rhythmInfo, chainInfo) {
  if (!seq.length) return [];
  const blocks = encodeBlocks(seq);
  const activeModels = [];

  for (const rd of ALL_56_ROADS) {
    let matched = false;
    try {
      matched = Boolean(rd.match(seq, blocks));
    } catch (_) {
      matched = false;
    }
    if (!matched) continue;

    const targetSide = rd.next_side(seq, blocks);
    let histHits = 0;
    let histTotal = 0;
    const scanStart = Math.max(1, seq.length - 320);

    for (let idx = scanStart; idx < seq.length; idx++) {
      const subSeq = seq.slice(0, idx);
      const subBl = encodeBlocks(subSeq);
      try {
        if (rd.match(subSeq, subBl)) {
          histTotal += 1;
          if (seq[idx] === rd.next_side(subSeq, subBl)) histHits += 1;
        }
      } catch (_) {
        // Bỏ qua lỗi mẫu lịch sử
      }
    }

    let blendedStrength = rd.base_strength;
    if (histTotal >= 2) {
      const empiricalP = (histHits + 2.0) / (histTotal + 4.0);
      blendedStrength = 0.35 * rd.base_strength + 0.65 * empiricalP;
    }

    if (rhythmInfo.group === rd.group) blendedStrength += 0.025;
    if (chainInfo.group === rd.group) blendedStrength += 0.025;
    if (chainInfo.group === "chop" && rd.group === "trend") blendedStrength -= 0.032;
    if (chainInfo.group === "trend" && rd.group === "chop") blendedStrength -= 0.025;

    blendedStrength = Math.max(0.52, Math.min(0.74, blendedStrength));
    const pLon = targetSide === LON ? blendedStrength : 1.0 - blendedStrength;

    activeModels.push({
      name: rd.id,
      code: rd.code,
      group: rd.group,
      target_side: targetSide,
      p: Number(pLon.toFixed(4)),
      weight: rd.weight,
      hits: histHits,
      samples: histTotal,
    });
  }

  return activeModels;
}

function computeBridgeRatios(activeRoads, blocks) {
  const groupScores = { trend: 0.0, chop: 0.0, pattern: 0.0, balance: 0.0 };
  const groupCounts = { trend: 0, chop: 0, pattern: 0, balance: 0 };

  for (const m of activeRoads) {
    const grp = Object.prototype.hasOwnProperty.call(groupScores, m.group) ? m.group : "pattern";
    const w = Math.max(0.05, Number(m.weight || 0.1)) * Math.max(0.05, Math.abs(Number(m.p || 0.5) - 0.5) * 4.0 + 0.5);
    groupScores[grp] += w;
    groupCounts[grp] += 1;
  }

  const totalScore = Object.values(groupScores).reduce((a, b) => a + b, 0);
  let ratios;
  if (totalScore <= 0) {
    if (blocks.length && blocks[blocks.length - 1][1] >= 3) {
      ratios = { cau_bet: 65.0, cau_1_1: 15.0, cau_khuon_nhi: 10.0, cau_can_cua: 10.0 };
    } else if (blocks.length >= 3 && blocks.slice(-3).every((b) => b[1] === 1)) {
      ratios = { cau_bet: 15.0, cau_1_1: 65.0, cau_khuon_nhi: 10.0, cau_can_cua: 10.0 };
    } else {
      ratios = { cau_bet: 25.0, cau_1_1: 25.0, cau_khuon_nhi: 25.0, cau_can_cua: 25.0 };
    }
  } else {
    const pBet = Number(((groupScores.trend / totalScore) * 100.0).toFixed(1));
    const p11 = Number(((groupScores.chop / totalScore) * 100.0).toFixed(1));
    const pPat = Number(((groupScores.pattern / totalScore) * 100.0).toFixed(1));
    const pBal = Number(Math.max(0.0, 100.0 - pBet - p11 - pPat).toFixed(1));
    ratios = { cau_bet: pBet, cau_1_1: p11, cau_khuon_nhi: pPat, cau_can_cua: pBal };
  }

  const topRoads = [...activeRoads]
    .sort((a, b) => b.weight * (Math.abs(b.p - 0.5) + 0.1) - a.weight * (Math.abs(a.p - 0.5) + 0.1))
    .slice(0, 5);

  return {
    percentages: ratios,
    matchedCounts: {
      bet: groupCounts.trend,
      dao_1_1: groupCounts.chop,
      khuon_nhip: groupCounts.pattern,
      can_cua: groupCounts.balance,
      totalMatched: activeRoads.length,
    },
    topMatchedRoads: topRoads.map((r) => ({
      id: r.name,
      code: r.code,
      group: r.group,
      targetVi: vi(r.target_side),
      p: r.p,
      hits: r.hits,
      samples: r.samples,
    })),
  };
}

function getRoadMem(learner, roadId) {
  if (!learner.roads[roadId]) {
    learner.roads[roadId] = { total: 0, wins: 0, losses: 0, weight_mult: 1.0 };
  }
  return learner.roads[roadId];
}

function getLearnedWeight(learner, roadId, baseWeight) {
  const mem = getRoadMem(learner, roadId);
  if (mem.total <= 0) return baseWeight;
  const acc = mem.wins / mem.total;
  const perfFactor = Math.max(0.55, Math.min(1.85, 0.7 + acc * 1.1));
  return Number((baseWeight * (0.5 * mem.weight_mult + 0.5 * perfFactor)).toFixed(4));
}

function recordOutcome(learner, predMeta, actualSide) {
  if (!predMeta || !actualSide) return;
  const isWin = predMeta.side === actualSide;

  if (predMeta.roadId) {
    const mem = getRoadMem(learner, predMeta.roadId);
    mem.total += 1;
    if (isWin) {
      mem.wins += 1;
      mem.weight_mult = Number(Math.min(1.95, mem.weight_mult + 0.08).toFixed(4));
    } else {
      mem.losses += 1;
      mem.weight_mult = Number(Math.max(0.45, mem.weight_mult - 0.12).toFixed(4));
    }
  }

  if (predMeta.chainKey) {
    learner.chains[predMeta.chainKey] = learner.chains[predMeta.chainKey] || { wins: 0, total: 0 };
    learner.chains[predMeta.chainKey].total += 1;
    if (isWin) learner.chains[predMeta.chainKey].wins += 1;
  }

  const votes = predMeta.votes || {};
  learner.methods = Object.assign(createDefaultMethods(), learner.methods || {});
  for (const [mKey, mSide] of Object.entries(votes)) {
    const mObj = learner.methods[mKey];
    if (!mObj) continue;
    mObj.total += 1;
    if (mSide === actualSide) {
      mObj.wins += 1;
      mObj.w = Number(Math.min(1.8, mObj.w + 0.05).toFixed(3));
    } else {
      mObj.w = Number(Math.max(0.5, mObj.w - 0.05).toFixed(3));
    }
  }

  learner.lossStreak = isWin ? 0 : Number(learner.lossStreak || 0) + 1;
}

function computePrediction(history, learner) {
  const seq = history.map((x) => x.result).filter(Boolean);
  const blocks = encodeBlocks(seq);

  const singleRhythm = analyzeSingleRoadRhythm(seq, blocks);
  const chainInfo = analyzeChainStructures(seq, blocks, learner.chains || {});
  const markovInfo = multiOrderMarkovEngine(seq);
  const momentumInfo = emaRsiMomentumEngine(seq);
  const zInfo = zscoreMeanReversionEngine(seq);
  const ngramInfo = ngramHistoryEngine(seq);
  const bigEyeInfo = bigEyeDerivedEngine(blocks);
  const activeRoads = evaluateAllRoads(seq, singleRhythm, chainInfo);
  const bridgeRatios = computeBridgeRatios(activeRoads, blocks);

  const entropyPct = Math.round((1.0 - chainInfo.entropy) * 100);
  const telemetry = {
    chainType: chainInfo.chainName,
    rhythmPhase: singleRhythm.rhythmCode,
    markovText: markovInfo.text,
    entropyText: `Rõ nhịp ${entropyPct}%`,
  };

  let bestItem = null;
  let bestScore = -1.0;
  let lonRoadSum = 0.0;
  let nhoRoadSum = 0.0;
  let totalRoadW = 0.0;

  for (const m of activeRoads) {
    const lw = getLearnedWeight(learner, m.name, m.weight);
    const alignRhythm = m.target_side === singleRhythm.side ? 1.15 : 0.93;
    const alignChain = m.target_side === chainInfo.side ? 1.15 : 0.93;
    const sampleBonus = m.samples >= 3 ? 0.85 + (m.hits / m.samples) * 0.45 : 1.0;
    const confBoost = 0.7 + Math.abs(m.p - 0.5) * 9.0;
    const score = lw * alignRhythm * alignChain * sampleBonus * confBoost;

    if (m.target_side === LON) lonRoadSum += lw * m.p;
    else nhoRoadSum += lw * (1.0 - m.p);
    totalRoadW += lw;

    if (score > bestScore) {
      bestScore = score;
      bestItem = m;
    }
  }

  const pRoadLon =
    totalRoadW > 0 && bestItem
      ? 0.62 * bestItem.p + 0.38 * (lonRoadSum / Math.max(0.0001, lonRoadSum + nhoRoadSum))
      : chainInfo.pLon;
  const sideRoad = pRoadLon >= 0.5 ? LON : NHO;

  const mw = learner.methods || {};
  const engines = [
    { key: "roads56", pLon: pRoadLon, side: sideRoad, weight: 0.30 * (mw.roads56?.w ?? 1.0) },
    { key: "singleRhythm", pLon: singleRhythm.pLon, side: singleRhythm.side, weight: 0.16 * (mw.singleRhythm?.w ?? 1.0) },
    { key: "chainStruct", pLon: chainInfo.pLon, side: chainInfo.side, weight: 0.16 * (mw.chainStruct?.w ?? 1.0) },
    { key: "markov", pLon: markovInfo.pLon, side: markovInfo.side, weight: 0.14 * (mw.markov?.w ?? 1.0) },
    { key: "momentum", pLon: momentumInfo.pLon, side: momentumInfo.side, weight: 0.08 * (mw.momentum?.w ?? 1.0) },
    { key: "meanRev", pLon: zInfo.pLon, side: zInfo.side, weight: 0.06 * (mw.meanRev?.w ?? 1.0) },
    { key: "ngram", pLon: ngramInfo.pLon, side: ngramInfo.side, weight: (ngramInfo.total > 0 ? 0.06 : 0.02) * (mw.ngram?.w ?? 1.0) },
    { key: "bigEye", pLon: bigEyeInfo.pLon, side: bigEyeInfo.side, weight: 0.06 * (mw.bigEye?.w ?? 1.0) },
  ];

  const sumW = engines.reduce((acc, e) => acc + e.weight, 0);
  let ensemblePLon = sumW > 0 ? engines.reduce((acc, e) => acc + e.pLon * e.weight, 0) / sumW : 0.5;
  const votes = Object.fromEntries(engines.map((e) => [e.key, e.side]));

  let finalSide = ensemblePLon >= 0.5 ? LON : NHO;
  let agreeCount = engines.filter((e) => e.side === finalSide).length;

  let antiTiltNote = "";
  if (Number(learner.lossStreak || 0) >= 2 && agreeCount <= 4) {
    finalSide = opp(finalSide);
    antiTiltNote = " • Đảo thoát gãy";
  }

  const rawProb = finalSide === LON ? ensemblePLon : 1.0 - ensemblePLon;
  const boostByConsensus = (agreeCount - 4) * 0.022;
  const adjProb = Math.min(0.89, Math.max(0.53, rawProb + boostByConsensus));
  const pct = Math.round(adjProb * 100);

  const primaryName = bestItem ? bestItem.code : singleRhythm.rhythmCode;
  const sampleTag = bestItem && bestItem.samples > 0 ? ` (${bestItem.hits}/${bestItem.samples})` : "";

  return {
    pickVi: vi(finalSide),
    side: finalSide,
    rate: pct,
    roadId: bestItem ? bestItem.name : `rhythm_${singleRhythm.group}`,
    chainKey: chainInfo.chainKey,
    votes,
    patternLabel: `${primaryName}${sampleTag} • ${agreeCount}/8 PP${antiTiltNote}`,
    subLabel: `${chainInfo.chainName} (${chainInfo.rhythmSummary}) | ${singleRhythm.phaseLabel}`,
    bridgeRatios,
    telemetry,
  };
}

// ==============================================================================
// HỢP DỮ LIỆU WINGO 30S (MULTI-SOURCE & PROXY FALLBACK CHỐNG CHẶN)
// ==============================================================================
function parseHistoryItem(item) {
  if (!item || typeof item !== "object") return null;
  const maPhien = String(item.issueNumber ?? item.issue ?? item.period ?? item.roundId ?? "").trim();
  const rawNum =
    item.number !== undefined && item.number !== null
      ? item.number
      : item.premium ?? item.result ?? item.openCode ?? "";
  const so = Number.parseInt(String(rawNum).trim(), 10);
  if (!maPhien || Number.isNaN(so) || so < 0 || so > 9) return null;

  const maCau = so >= 5 ? "L" : "N";
  const side = maCau === "L" ? LON : NHO;
  return {
    ma_phien: maPhien,
    so,
    lon_nho: maCau === "L" ? "LỚN" : "NHỎ",
    ma_cau: maCau,
    issue: maPhien,
    result: side,
    labelVi: vi(side),
    numsText: String(so),
  };
}

function extractHistoryList(payload) {
  if (Array.isArray(payload)) return payload;
  if (!payload || typeof payload !== "object") return [];
  if (payload.data && Array.isArray(payload.data.list)) return payload.data.list;
  if (Array.isArray(payload.list)) return payload.list;
  if (Array.isArray(payload.items)) return payload.items;
  if (Array.isArray(payload.data)) return payload.data;
  return [];
}

async function fetchSingleCandidate(candidate, timeoutMs = 6500) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  const t0 = performance.now();
  try {
    const resp = await fetch(candidate.url, {
      method: "GET",
      signal: controller.signal,
      headers: {
        "User-Agent":
          "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
        Accept: "application/json, text/plain, */*",
        "Accept-Language": "vi-VN,vi;q=0.9,en-US;q=0.8,en;q=0.7",
        "Cache-Control": "no-cache",
        Referer: "https://draw.ar-lottery01.com/",
      },
    });
    if (!resp.ok) {
      return { ok: false, error: `HTTP ${resp.status}` };
    }
    const raw = await resp.json();
    let data = raw;
    if (candidate.wrapped && raw && typeof raw.contents === "string") {
      data = JSON.parse(raw.contents);
    }
    if (data && typeof data === "object") {
      return {
        ok: true,
        source: candidate.label,
        latencyMs: Math.round(performance.now() - t0),
        data,
      };
    }
    return { ok: false, error: "Dữ liệu rỗng" };
  } catch (err) {
    return { ok: false, error: err?.name === "AbortError" ? "Timeout" : String(err?.message || "Lỗi mạng").slice(0, 60) };
  } finally {
    clearTimeout(timer);
  }
}

async function fetchJsonAggregated(targetUrl) {
  const encoded = encodeURIComponent(targetUrl);
  const candidates = [
    { label: "Node Direct", url: targetUrl, wrapped: false },
    { label: "CorsProxy", url: `https://corsproxy.io/?${encoded}`, wrapped: false },
    { label: "AllOrigins", url: `https://api.allorigins.win/get?url=${encoded}`, wrapped: true },
    { label: "CodeTabs", url: `https://api.codetabs.com/v1/proxy?quest=${encoded}`, wrapped: false },
  ];

  // Gọi song song các nguồn để lấy phản hồi nhanh nhất và có phương án dự phòng nếu nguồn chính bị chặn
  const results = await Promise.all(candidates.map((c) => fetchSingleCandidate(c)));
  const okResults = results.filter((r) => r.ok);
  if (okResults.length > 0) {
    okResults.sort((a, b) => a.latencyMs - b.latencyMs);
    return {
      ...okResults[0],
      sourcesOk: okResults.map((x) => x.source),
    };
  }

  const lastError = results[results.length - 1]?.error || "Không thể kết nối API";
  return { ok: false, error: lastError, data: null };
}

async function getWingoSnapshot(pageSize = 15) {
  const ts = Date.now();
  const stateUrl = WINGO_STATE_URL.replace("{ts}", String(ts));
  const histUrl = WINGO_HISTORY_URL
    .replace("{pageNo}", "1")
    .replace("{pageSize}", String(pageSize))
    .replace("{ts}", String(ts));

  const [stateRes, histRes] = await Promise.all([fetchJsonAggregated(stateUrl), fetchJsonAggregated(histUrl)]);

  const currentObj = stateRes?.data?.current || {};
  const current = {
    issue: String(currentObj.issueNumber || "").trim(),
    endTime: Number(currentObj.endTime || 0),
  };

  // Hợp nhất & khử trùng lặp lịch sử từ dữ liệu nhận được
  const rawItems = extractHistoryList(histRes?.data);
  const dedupMap = new Map();
  for (const item of rawItems) {
    const parsed = parseHistoryItem(item);
    if (parsed && !dedupMap.has(parsed.issue)) {
      dedupMap.set(parsed.issue, parsed);
    }
  }
  const history = Array.from(dedupMap.values());

  return {
    ok: Boolean(stateRes.ok || histRes.ok),
    source: histRes.ok ? histRes.source : stateRes.source || "API",
    latencyMs: Math.max(stateRes.latencyMs || 0, histRes.latencyMs || 0),
    error: stateRes.ok || histRes.ok ? "" : histRes.error || stateRes.error || "",
    current,
    history,
  };
}

function seedHistory(settledHistory, parsedList) {
  const existing = new Set(settledHistory.map((x) => x.issue));
  let added = false;
  for (const it of [...parsedList].reverse()) {
    if (!existing.has(it.issue)) {
      settledHistory.push({
        issue: it.issue,
        result: it.result,
        labelVi: it.labelVi,
        numsText: it.numsText,
      });
      existing.add(it.issue);
      added = true;
    }
  }
  if (settledHistory.length > 500) {
    settledHistory.splice(0, settledHistory.length - 500);
  }
  return added;
}

function formatTimeHMS() {
  const now = new Date();
  return now.toTimeString().slice(0, 8);
}

async function syncPredictPayload(pageSize = 15) {
  const snap = await getWingoSnapshot(pageSize);

  const settledHistory = APP_STATE.settled_history;
  const evalHistory = APP_STATE.eval_history;
  const learner = APP_STATE.learner;

  if (snap.ok && snap.history.length) {
    seedHistory(settledHistory, snap.history);
  }

  const latest = snap.history[0] || null;
  const settledIssue = latest ? latest.issue : "--";
  const side = latest ? latest.result : null;
  const actualVi = side ? vi(side) : "--";
  const numsText = latest ? latest.numsText : "";
  const nextIssue = snap.current.issue || "--";

  const settledKey = settledIssue !== "--" && side ? `${settledIssue}:${side}:${numsText}` : "";
  const isNewSettled = Boolean(settledKey && settledKey !== APP_STATE.last_seen_settled_key);
  let outcomeEvent = null;

  if (isNewSettled) {
    APP_STATE.last_seen_settled_key = settledKey;
    if (!settledHistory.some((x) => x.issue === settledIssue)) {
      settledHistory.push({
        issue: settledIssue,
        result: side,
        labelVi: actualVi,
        numsText,
      });
      if (settledHistory.length > 500) {
        settledHistory.splice(0, settledHistory.length - 500);
      }
    }

    const activePred = APP_STATE.active_prediction;
    if (activePred) {
      const evalIssue = activePred.issue && activePred.issue !== "--" ? activePred.issue : settledIssue;
      const isWin = activePred.side === side;
      recordOutcome(learner, activePred, side);

      outcomeEvent = {
        issue: evalIssue,
        status: isWin ? "WIN" : "LOSE",
        actualVi,
        patternLabel: activePred.patternLabel || "",
        subLabel: activePred.subLabel || "",
      };

      if (!evalHistory.some((item) => item.issue === evalIssue)) {
        evalHistory.unshift({
          issue: evalIssue,
          pickVi: activePred.pickVi || "--",
          rate: activePred.rate || 50,
          patternLabel: activePred.patternLabel || "",
          actualVi,
          numsText,
          isWin,
          status: isWin ? "WIN" : "LOSE",
          evaluation: isWin ? "Thắng (WIN)" : "Thua (LOSE)",
          time: formatTimeHMS(),
        });
        if (evalHistory.length > 200) evalHistory.length = 200;
      }

      APP_STATE.active_prediction = null;
    }
  }

  const forecastIssue = nextIssue !== "--" ? nextIssue : settledIssue;
  let activePred = APP_STATE.active_prediction;

  if (!activePred || (forecastIssue !== "--" && activePred.issue !== forecastIssue && !isNewSettled)) {
    const nextPred = computePrediction(settledHistory, learner);
    activePred = {
      issue: forecastIssue,
      ...nextPred,
    };
    APP_STATE.active_prediction = activePred;
  }

  saveState(APP_STATE);

  const seqRecent = settledHistory.slice(-36).map((x) => x.result);
  const blocks = encodeBlocks(seqRecent);
  const runLens = blocks.length
    ? blocks
        .slice(-7)
        .map((b) => `${shortCode(b[0])}${b[1]}`)
        .join("-")
    : "--";

  const wins = evalHistory.filter((item) => item.isWin).length;
  const totalEval = evalHistory.length;

  return {
    ok: snap.ok,
    source: snap.source,
    latencyMs: snap.latencyMs,
    error: snap.error,
    settledIssue,
    nextIssue,
    endTime: snap.current.endTime,
    actualVi,
    numsText,
    prediction: activePred,
    bridgeRatios: activePred.bridgeRatios || {},
    outcomeEvent,
    telemetry: activePred.telemetry || {},
    recent24: settledHistory.slice(-24),
    runLens,
    seqCount: settledHistory.length,
    stats: {
      wins,
      loses: totalEval - wins,
      total: totalEval,
      rate: totalEval ? Math.round((wins / totalEval) * 100) : 0,
    },
    evalHistory: evalHistory.slice(0, 100),
  };
}

function buildThongkePayload(limit = null) {
  const evalHistory = APP_STATE.eval_history || [];
  const wins = evalHistory.filter((item) => item.isWin).length;
  const total = evalHistory.length;
  const loses = total - wins;
  const rate = total > 0 ? Number(((wins / total) * 100).toFixed(2)) : 0.0;

  let sessions = evalHistory.map((item) => {
    const isWin = Boolean(item.isWin);
    return {
      issue: item.issue || "--",
      pickVi: item.pickVi || "--",
      actualVi: item.actualVi || "--",
      numsText: item.numsText || "",
      rate: item.rate || 50,
      patternLabel: item.patternLabel || "",
      status: isWin ? "WIN" : "LOSE",
      evaluation: isWin ? "Thắng (WIN)" : "Thua (LOSE)",
      time: item.time || "",
    };
  });

  if (limit !== null && limit > 0) {
    sessions = sessions.slice(0, limit);
  }

  return {
    ok: true,
    summary: {
      totalWin: wins,
      totalLoss: loses,
      totalEvaluated: total,
      winrate: rate,
      lossStreak: Number(APP_STATE.learner?.lossStreak || 0),
    },
    sessions,
  };
}

// ==============================================================================
// HTTP REST API SERVER (NODE THUẦN)
// ==============================================================================
function sendJson(res, statusCode, payload) {
  const body = JSON.stringify(payload);
  res.writeHead(statusCode, {
    "Content-Type": "application/json; charset=utf-8",
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Methods": "GET, POST, HEAD, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type, Authorization",
    "Cache-Control": "no-store",
  });
  res.end(body);
}

const server = http.createServer(async (req, res) => {
  const method = (req.method || "GET").toUpperCase();
  if (method === "OPTIONS") {
    res.writeHead(204, {
      "Access-Control-Allow-Origin": "*",
      "Access-Control-Allow-Methods": "GET, POST, HEAD, OPTIONS",
      "Access-Control-Allow-Headers": "Content-Type, Authorization",
    });
    res.end();
    return;
  }

  const parsedUrl = new URL(req.url || "/", `http://${req.headers.host || "localhost"}`);
  const pathname = parsedUrl.pathname;

  try {
    if (pathname === "/") {
      if (method === "HEAD") {
        res.writeHead(200, { "Access-Control-Allow-Origin": "*" });
        res.end();
        return;
      }
      const payload = await syncPredictPayload(15);
      const pred = payload.prediction || {};
      const nextIssue = payload.nextIssue || "--";
      const message = `Phiên kế tiếp ${nextIssue}: Dự đoán ${pred.pickVi || "--"} (${pred.rate || 50}%) • ${pred.patternLabel || ""}`;

      sendJson(res, 200, {
        ok: payload.ok ?? true,
        service: "WinGo 30S Node.js Engine",
        message,
        settledIssue: payload.settledIssue,
        nextIssue,
        endTime: payload.endTime || 0,
        prediction: pred,
        bridgeRatios: payload.bridgeRatios || {},
        telemetry: payload.telemetry || {},
        stats: payload.stats || {},
        endpoints: ["/", "/thongke", "/lichsu", "/api/health", "/api/predict", "/api/reset"],
      });
      return;
    }

    if (pathname === "/thongke" && method === "GET") {
      const limitParam = parsedUrl.searchParams.get("limit");
      const limit = limitParam ? Number.parseInt(limitParam, 10) : null;
      await syncPredictPayload(15);
      sendJson(res, 200, buildThongkePayload(limit && limit > 0 ? limit : null));
      return;
    }

    if (pathname === "/lichsu" && method === "GET") {
      await syncPredictPayload(15);
      const limitParam = parsedUrl.searchParams.get("limit");
      const limit = limitParam ? Number.parseInt(limitParam, 10) : null;
      const histType = (parsedUrl.searchParams.get("type") || "all").toLowerCase().trim();

      let settled = [...(APP_STATE.settled_history || [])].reverse();
      let evaluated = [...(APP_STATE.eval_history || [])];

      if (limit && limit > 0) {
        settled = settled.slice(0, limit);
        evaluated = evaluated.slice(0, limit);
      }

      if (histType === "settled") {
        sendJson(res, 200, { ok: true, count: settled.length, settledHistory: settled });
        return;
      }
      if (histType === "eval") {
        sendJson(res, 200, { ok: true, count: evaluated.length, evalHistory: evaluated });
        return;
      }

      sendJson(res, 200, {
        ok: true,
        settledCount: settled.length,
        evalCount: evaluated.length,
        settledHistory: settled,
        evalHistory: evaluated,
      });
      return;
    }

    if (pathname === "/api/health" && method === "GET") {
      sendJson(res, 200, { ok: true, service: "WinGo 30S Node.js Engine", roads: ALL_56_ROADS.length });
      return;
    }

    if (pathname === "/api/predict" && method === "GET") {
      const psRaw = Number.parseInt(parsedUrl.searchParams.get("pageSize") || "15", 10);
      const pageSize = Math.min(50, Math.max(10, Number.isNaN(psRaw) ? 15 : psRaw));
      const payload = await syncPredictPayload(pageSize);
      sendJson(res, 200, payload);
      return;
    }

    if (pathname === "/api/reset" && method === "POST") {
      APP_STATE = createDefaultState();
      saveState(APP_STATE);
      sendJson(res, 200, { ok: true, message: "Đã reset toàn bộ lịch sử & bộ nhớ thuật toán Node.js." });
      return;
    }

    sendJson(res, 404, { ok: false, error: "Not Found" });
  } catch (err) {
    sendJson(res, 500, { ok: false, error: String(err?.message || "Internal Server Error") });
  }
});

server.listen(PORT, "0.0.0.0", () => {
  console.log(`WinGo 30S Node.js server listening on port ${PORT}`);
});