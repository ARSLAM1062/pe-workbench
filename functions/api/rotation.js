function jsonResponse(payload, status = 200) {
  return new Response(JSON.stringify(payload), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Access-Control-Allow-Origin": "*",
    },
  });
}

async function fetchEastmoneyHFQ(secid) {
  const url = `https://push2his.eastmoney.com/api/qt/stock/kline/get?secid=${secid}&fields1=f1,f2,f3,f4,f5,f6&fields2=f51,f53&klt=101&fqt=2&beg=20190101&end=20500000`;
  const resp = await fetch(url, {
    headers: {
      "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36",
      "Referer": "https://quote.eastmoney.com/",
    },
  });
  if (!resp.ok) throw new Error(`Eastmoney HTTP ${resp.status}`);
  const data = await resp.json();
  const klines = data?.data?.klines;
  if (!Array.isArray(klines) || klines.length === 0) {
    throw new Error(`未能获取到 ${secid} 的后复权日线数据`);
  }
  const map = new Map();
  for (const row of klines) {
    const [date, closeStr] = String(row).split(",");
    const close = Number(closeStr);
    if (date && Number.isFinite(close) && close > 0) {
      map.set(date, close);
    }
  }
  return map;
}

function calcMetrics(navs, dates) {
  if (navs.length < 2) return { annualReturn: 0, maxDrawdown: 0 };
  const start = new Date(dates[0]);
  const end = new Date(dates[dates.length - 1]);
  const years = Math.max((end - start) / (365.25 * 24 * 3600 * 1000), 0.1);
  const totalReturn = navs[navs.length - 1] / navs[0];
  const annualReturn = (Math.pow(totalReturn, 1 / years) - 1) * 100;

  let peak = navs[0];
  let maxDD = 0;
  for (const v of navs) {
    if (v > peak) peak = v;
    const dd = (peak - v) / peak;
    if (dd > maxDD) maxDD = dd;
  }
  return {
    annualReturn: Number(annualReturn.toFixed(2)),
    maxDrawdown: Number((maxDD * 100).toFixed(2)),
  };
}

async function fetchTencentHFQ(symbol) {
  const url = `https://web.ifzq.gtimg.cn/appstock/app/fqkline/get?param=${symbol},day,2019-01-01,2050-01-01,2000,hfq`;
  const resp = await fetch(url, {
    headers: {
      "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36",
    },
  });
  if (!resp.ok) throw new Error(`Tencent HTTP ${resp.status}`);
  const data = await resp.json();
  const node = data?.data?.[symbol];
  const klines = node?.hfqday || node?.day;
  if (!Array.isArray(klines) || klines.length === 0) {
    throw new Error(`未能获取到 ${symbol} 的腾讯后复权日线数据`);
  }
  const map = new Map();
  for (const row of klines) {
    const date = String(row[0] || "").slice(0, 10);
    const close = Number(row[2]);
    if (date && Number.isFinite(close) && close > 0) {
      map.set(date, close);
    }
  }
  return map;
}

async function fetchSinaKLine(symbol) {
  const url = `https://quotes.sina.cn/cn/api/json_v2.php/CN_MarketDataService.getKLineData?symbol=${symbol}&scale=240&ma=no&datalen=1500`;
  const resp = await fetch(url, {
    headers: {
      "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36",
      "Referer": "https://finance.sina.com.cn/",
    },
  });
  if (!resp.ok) throw new Error(`Sina HTTP ${resp.status}`);
  const list = await resp.json();
  if (!Array.isArray(list) || list.length === 0) {
    throw new Error(`Sina 无 ${symbol} 数据`);
  }
  const map = new Map();
  for (const row of list) {
    const date = String(row.day || "").slice(0, 10);
    const close = Number(row.close);
    if (date && Number.isFinite(close) && close > 0) {
      map.set(date, close);
    }
  }
  return map;
}

async function fetchHFQWithFallback(tencentSymbol, emSecid) {
  const errors = [];
  for (const [name, fn] of [
    ["Tencent", () => fetchTencentHFQ(tencentSymbol)],
    ["Sina", () => fetchSinaKLine(tencentSymbol)],
    ["Eastmoney", () => fetchEastmoneyHFQ(emSecid)],
  ]) {
    try {
      return await fn();
    } catch (err) {
      errors.push(`${name}: ${err.message}`);
    }
  }
  throw new Error(errors.join(" | "));
}

export async function onRequestGet() {
  try {
    const [map159915, map512890] = await Promise.all([
      fetchHFQWithFallback("sz159915", "0.159915"),
      fetchHFQWithFallback("sh512890", "1.512890"),
    ]);

    const dates = [];
    const pCyb = [];
    const pHl = [];
    for (const [d, v1] of map159915.entries()) {
      const v2 = map512890.get(d);
      if (v2 !== undefined) {
        dates.push(d);
        pCyb.push(v1);
        pHl.push(v2);
      }
    }

    if (dates.length < 30) {
      throw new Error("对齐后的有效交易日数据不足");
    }

    const ratios = pCyb.map((v, i) => v / pHl[i]);
    const windowSize = 1210; // 约 5 年交易日
    const percentiles = ratios.map((r, i) => {
      const start = Math.max(0, i - windowSize + 1);
      const slice = ratios.slice(start, i + 1);
      const leCount = slice.filter((x) => x <= r).length;
      return (leCount / slice.length) * 100;
    });

    // 三段式单向棘轮回测
    let wCyb = 0.5; // 初始 50/50 或按第一日分位初始化
    const q0 = percentiles[0];
    if (q0 <= 8) wCyb = 1.0;
    else if (q0 <= 12) wCyb = 0.7;
    else if (q0 <= 18) wCyb = 0.3;
    else if (q0 >= 92) wCyb = 0.0;
    else if (q0 >= 88) wCyb = 0.3;
    else if (q0 >= 82) wCyb = 0.7;
    else wCyb = 0.3;

    const navRatchet = [1.0];
    const navCyb = [1.0];
    const navHl = [1.0];
    let tradeCount = 0;

    for (let i = 1; i < dates.length; i++) {
      const rCyb = pCyb[i] / pCyb[i - 1] - 1;
      const rHl = pHl[i] / pHl[i - 1] - 1;
      const portRet = wCyb * rCyb + (1 - wCyb) * rHl;

      navRatchet.push(navRatchet[i - 1] * (1 + portRet));
      navCyb.push(navCyb[i - 1] * (1 + rCyb));
      navHl.push(navHl[i - 1] * (1 + rHl));

      const q = percentiles[i];
      if (q <= 18) {
        const target = q <= 8 ? 1.0 : q <= 12 ? 0.7 : 0.3;
        if (target > wCyb + 0.049) {
          wCyb = target;
          tradeCount++;
        }
      } else if (q >= 82) {
        const target = q >= 92 ? 0.0 : q >= 88 ? 0.3 : 0.7;
        if (target < wCyb - 0.049) {
          wCyb = target;
          tradeCount++;
        }
      }
    }

    const latestQ = percentiles[percentiles.length - 1];
    const latestR = ratios[ratios.length - 1];
    let marketState = "中性宽幅滞回带（锁仓静默区）";
    if (latestQ <= 8) marketState = "创业板极度低估（满仓区 ≤8%）";
    else if (latestQ <= 12) marketState = "创业板深度低估（主攻区 8%~12%）";
    else if (latestQ <= 18) marketState = "创业板初步低估（试探区 12%~18%）";
    else if (latestQ >= 92) marketState = "创业板极度高估（满仓防御 ≥92%）";
    else if (latestQ >= 88) marketState = "创业板深度高估（防御区 88%~92%）";
    else if (latestQ >= 82) marketState = "创业板初步高估（止盈区 82%~88%）";

    return jsonResponse({
      latest_date: dates[dates.length - 1],
      latest_ratio: Number(latestR.toFixed(4)),
      latest_percentile: Number(latestQ.toFixed(1)),
      market_state: marketState,
      trade_count: tradeCount,
      metrics: {
        ratchet: calcMetrics(navRatchet, dates),
        cyb: calcMetrics(navCyb, dates),
        hl: calcMetrics(navHl, dates),
      },
      dates,
      ratios: ratios.map((v) => Number(v.toFixed(4))),
      percentiles: percentiles.map((v) => Number(v.toFixed(1))),
      nav_ratchet: navRatchet.map((v) => Number(v.toFixed(3))),
      nav_cyb: navCyb.map((v) => Number(v.toFixed(3))),
      nav_hl: navHl.map((v) => Number(v.toFixed(3))),
    });
  } catch (err) {
    return jsonResponse({ error: err.message || "轮动数据获取失败" }, 500);
  }
}
