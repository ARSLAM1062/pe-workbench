import nodemailer from "nodemailer";

const API_URL = "https://pe-workbench.pages.dev/api/rotation";

async function main() {
  const resp = await fetch(API_URL);
  if (!resp.ok) {
    throw new Error(`API 请求失败: HTTP ${resp.status}`);
  }
  const data = await resp.json();
  const q = Number(data.latest_percentile);
  const r = data.latest_ratio;
  const date = data.latest_date;
  const state = data.market_state;

  console.log(`[${date}] Rt=${r}, Qt=${q}%, 状态=${state}`);

  const force = process.env.FORCE_NOTIFY === "true";
  const triggered = q <= 18 || q >= 82;

  if (!triggered && !force) {
    console.log("当前处于中性区 (18% < Qt < 82%)，静默不发邮件。");
    return;
  }

  const smtpUser = process.env.SMTP_USER;
  const smtpPass = process.env.SMTP_PASS;
  const mailTo = process.env.MAIL_TO || smtpUser;
  const smtpHost = process.env.SMTP_HOST || "smtp.qq.com";
  const smtpPort = Number(process.env.SMTP_PORT || 465);

  if (!smtpUser || !smtpPass) {
    throw new Error("未配置 SMTP_USER 或 SMTP_PASS，请在 GitHub Secrets 中添加。");
  }

  const transporter = nodemailer.createTransport({
    host: smtpHost,
    port: smtpPort,
    secure: smtpPort === 465,
    auth: { user: smtpUser, pass: smtpPass },
  });

  const subject = triggered
    ? `【ETF轮动触发】${state} (Qt=${q}%)`
    : `【ETF轮动测试】当前中性区 (Qt=${q}%)`;

  const text = [
    `日期：${date}`,
    `最新比值 Rt (159915 / 512890)：${r}`,
    `5年滚动分位 Qt：${q}%`,
    `当前状态：${state}`,
    ``,
    `查看详情：https://pe-workbench.pages.dev/`,
  ].join("\n");

  await transporter.sendMail({
    from: `"ETF 轮动助手" <${smtpUser}>`,
    to: mailTo,
    subject,
    text,
  });

  console.log(`邮件已发送至 ${mailTo}`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
