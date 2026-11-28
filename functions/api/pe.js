function jsonResponse(payload, status = 200) {
  return new Response(JSON.stringify(payload), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Access-Control-Allow-Origin": "*",
    },
  });
}

const INDEX_MAP = {
  "000300": "沪深300",
  "399006": "创业板指",
  "000905": "中证500",
  "000001": "上证指数",
  "399001": "深证成指",
  "000688": "科创50",
};

async function resolveStock(query) {
  const q = (query || "").trim();
  if (!q) throw new Error("请输入股票/指数代码或名称");

  // 优先匹配常见指数名称
  for (const [code, name] of Object.entries(INDEX_MAP)) {
    if (q === name || q === code) {
      return { symbol: code, name, isIndex: true };
    }
  }

  const codeMatch = q.match(/\b(\d{6})\b/);
  if (codeMatch) {
    const code = codeMatch[1];
    try {
      const url = `https://searchapi.eastmoney.com/api/suggest/get?input=${encodeURIComponent(code)}&type=14&token=D43BF722C8E33BDC906FB84D85E726E1`;
      const resp = await fetch(url);
      const data = await resp.json();
      const hit = data?.QuotationCodeTable?.Data?.[0];
      return { symbol: code, name: hit?.Name || code, isIndex: false };
    } catch {
      return { symbol: code, name: code, isIndex: false };
    }
  }

  const url = `https://searchapi.eastmoney.com/api/suggest/get?input=${encodeURIComponent(q)}&type=14&token=D43BF722C8E33BDC906FB84D85E726E1`;
  const resp = await fetch(url);
  const data = await resp.json();
  const list = data?.QuotationCodeTable?.Data || [];
  const aShare = list.find((item) => /^\d{6}$/.test(item.Code)) || list[0];
  if (!aShare) {
    throw new Error(`未找到匹配的 A 股或指数：${q}`);
  }
  return { symbol: aShare.Code, name: aShare.Name, isIndex: false };
}

async function fetchBaiduPE(symbol) {
  const params = new URLSearchParams({
    openapi: "1",
    dspName: "iphone",
    tn: "tangram",
    client: "app",
    query: "市盈率(TTM)",
    code: symbol,
    word: "",
    resource_id: "51171",
    market: "ab",
    tag: "市盈率(TTM)",
    chart_select: "全部",
    industry_select: "",
    skip_industry: "1",
    finClientType: "pc",
  });
  const url = `https://gushitong.baidu.com/opendata?${params.toString()}`;
  const resp = await fetch(url, {
    headers: {
      "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36",
      "Referer": "https://gushitong.baidu.com/",
    },
  });
  const data = await resp.json();
  const chartInfo = data?.Result?.[0]?.DisplayData?.resultData?.tplData?.result?.chartInfo?.[0];
  const rawBody = chartInfo?.body;
  if (!Array.isArray(rawBody) || rawBody.length === 0) {
    throw new Error(`未能获取到 ${symbol} 的市盈率数据`);
  }

  const points = rawBody
    .map((row) => ({
      date: String(row[0] || "").slice(0, 10),
      value: Number(row[1]),
    }))
    .filter((p) => /^\d{4}-\d{2}-\d{2}$/.test(p.date) && Number.isFinite(p.value))
    .sort((a, b) => a.date.localeCompare(b.date));

  if (points.length === 0) {
    throw new Error(`${symbol} 无有效市盈率数据`);
  }
  return { points, source: "百度股市通" };
}

async function fetchLeguleguPE(symbol) {
  const url = `https://legulegu.com/api/s/base-info/${encodeURIComponent(symbol)}`;
  const resp = await fetch(url, {
    headers: {
      "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36",
      "Referer": "https://legulegu.com/",
    },
  });
  if (!resp.ok) throw new Error(`Legulegu HTTP ${resp.status}`);
  const data = await resp.json();
  const list = data?.data || data;
  if (!Array.isArray(list) || list.length === 0) {
    throw new Error("Legulegu 返回数据为空");
  }

  const points = list
    .map((item) => {
      const rawDate = String(item.date || item.tradeDate || "");
      const date = rawDate.includes("-")
        ? rawDate.slice(0, 10)
        : rawDate.length === 8
        ? `${rawDate.slice(0, 4)}-${rawDate.slice(4, 6)}-${rawDate.slice(6, 8)}`
        : "";
      const value = Number(item.peTTM ?? item.pe_ttm ?? item.pe);
      return { date, value };
    })
    .filter((p) => /^\d{4}-\d{2}-\d{2}$/.test(p.date) && Number.isFinite(p.value) && p.value > 0)
    .sort((a, b) => a.date.localeCompare(b.date));

  if (points.length === 0) {
    throw new Error("Legulegu 无有效市盈率数据");
  }
  return { points, source: "乐咕乐股" };
}

async function fetchDanjuanIndexPE(symbol, name) {
  const prefix = symbol.startsWith("39") ? "SZ" : "SH";
  const url = `https://danjuanfunds.com/djapi/index_eva/pe_history/${prefix}${symbol}?day=all`;
  const resp = await fetch(url, {
    headers: {
      "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36",
      "Referer": "https://danjuanfunds.com/",
    },
  });
  if (!resp.ok) throw new Error(`蛋卷基金 HTTP ${resp.status}`);
  const data = await resp.json();
  const list = data?.data?.index_eva_pe_growths;
  if (!Array.isArray(list) || list.length === 0) {
    throw new Error(`未能获取到指数 ${name}(${symbol}) 的市盈率数据`);
  }

  const points = list
    .map((item) => ({
      date: new Date(Number(item.ts)).toISOString().slice(0, 10),
      value: Number(item.pe),
    }))
    .filter((p) => /^\d{4}-\d{2}-\d{2}$/.test(p.date) && Number.isFinite(p.value) && p.value > 0)
    .sort((a, b) => a.date.localeCompare(b.date));

  if (points.length === 0) {
    throw new Error(`指数 ${name}(${symbol}) 无有效市盈率数据`);
  }
  return { points, source: "蛋卷基金" };
}

async function fetchPEWithFallback(symbol, name, isIndex) {
  if (isIndex) {
    return await fetchDanjuanIndexPE(symbol, name);
  }
  const fetchers = [fetchBaiduPE, fetchLeguleguPE];
  const errors = [];
  for (const fn of fetchers) {
    try {
      return await fn(symbol);
    } catch (err) {
      errors.push(err.message);
    }
  }
  throw new Error(`所有数据源均查询失败 (${errors.join(" | ")})`);
}

export async function onRequestGet(context) {
  try {
    const url = new URL(context.request.url);
    const q = url.searchParams.get("q") || "";
    const yearsParam = parseInt(url.searchParams.get("years") || "8", 10);
    const years = Number.isFinite(yearsParam) ? yearsParam : 8;

    const { symbol, name, isIndex } = await resolveStock(q);
    let { points, source } = await fetchPEWithFallback(symbol, name, isIndex);

    if (years > 0) {
      const latest = new Date(points[points.length - 1].date);
      const cutoff = new Date(latest);
      cutoff.setFullYear(cutoff.getFullYear() - years);
      const cutoffStr = cutoff.toISOString().slice(0, 10);
      points = points.filter((p) => p.date >= cutoffStr);
    }

    if (points.length === 0) {
      throw new Error(`${name}(${symbol}) 在所选时间区间内无有效数据`);
    }

    const values = points.map((p) => p.value);
    const n = values.length;
    const mean = values.reduce((acc, v) => acc + v, 0) / n;
    const variance = n > 1 ? values.reduce((acc, v) => acc + (v - mean) ** 2, 0) / (n - 1) : 0;
    const std = Math.sqrt(variance);
    const upper = mean + std;
    const lower = mean - std;

    const currentPe = values[n - 1];
    const currentDate = points[n - 1].date;
    const startDate = points[0].date;
    const percentile = (values.filter((v) => v <= currentPe).length / n) * 100;

    let zone = "合理区间（均值±1倍标准差之间）";
    if (currentPe >= upper) zone = "高估区间（高于 均值+1倍标准差）";
    else if (currentPe <= lower) zone = "低估区间（低于 均值-1倍标准差）";

    return jsonResponse({
      symbol,
      name,
      source,
      start_date: startDate,
      current_date: currentDate,
      count: n,
      current_pe: Number(currentPe.toFixed(2)),
      percentile: Number(percentile.toFixed(1)),
      mean: Number(mean.toFixed(2)),
      std: Number(std.toFixed(2)),
      upper: Number(upper.toFixed(2)),
      lower: Number(lower.toFixed(2)),
      zone,
      dates: points.map((p) => p.date),
      values: values.map((v) => Number(v.toFixed(2))),
    });
  } catch (err) {
    return jsonResponse({ error: err.message || "查询失败" }, 400);
  }
}
