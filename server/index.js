const express = require("express");
const { Client } = require("ssh2");
const cors = require("cors");

const app = express();
app.use(cors());
app.use(express.json({ limit: "20mb" }));

// 通用 SSH 执行函数
function sshExec(ssh, cmd) {
  return new Promise((resolve, reject) => {
    const conn = new Client();
    conn.on("ready", () => {
      conn.exec(cmd, (err, stream) => {
        if (err) return reject(err);
        let out = "", errOut = "";
        stream.on("data", d => (out += d));
        stream.stderr.on("data", d => (errOut += d));
        stream.on("close", () => {
          conn.end();
          resolve({ out, errOut });
        });
      });
    }).on("error", reject).connect({
      host: ssh.host,
      port: Number(ssh.port || 22),
      username: ssh.user,
      password: ssh.password
    });
  });
}

app.get("/", (req, res) => res.send("SSH Cloud Panel API is running"));

// 1. 测试连接
app.post("/api/test", async (req, res) => {
  try {
    const r = await sshExec(req.body, "echo OK");
    res.json({ ok: true, log: r.out.trim() });
  } catch (e) {
    res.json({ ok: false, msg: e.message });
  }
});

// 2. 放行防火墙端口
app.post("/api/firewall/open", async (req, res) => {
  const { ssh, port } = req.body;
  const p = Number(port);
  if (!p || isNaN(p) || p < 1 || p > 65535) {
    return res.json({ ok: false, msg: "端口非法" });
  }
  try {
    const cmd = `
      (command -v ufw >/dev/null && ufw allow ${p}/tcp) || true;
      (command -v firewall-cmd >/dev/null && firewall-cmd --permanent --add-port=${p}/tcp && firewall-cmd --reload) || true;
      iptables -I INPUT -p tcp --dport ${p} -j ACCEPT 2>/dev/null || true;
      echo "port ${p} firewall opened"
    `;
    const r = await sshExec(ssh, cmd);
    res.json({ ok: true, log: r.out + r.errOut });
  } catch (e) {
    res.json({ ok: false, msg: e.message });
  }
});

// 3. 列 Nginx 配置
app.post("/api/nginx/list", async (req, res) => {
  try {
    const r = await sshExec(req.body, "ls -1 /etc/nginx/sites-available 2>/dev/null");
    res.json({ ok: true, list: r.out.split("\n").filter(Boolean) });
  } catch (e) {
    res.json({ ok: false, msg: e.message });
  }
});

// 4. 读取 Nginx 配置
app.post("/api/nginx/read", async (req, res) => {
  const { ssh, name } = req.body;
  if (!name || name.includes("..") || name.includes("/")) {
    return res.json({ ok: false, msg: "非法文件名" });
  }
  try {
    const r = await sshExec(ssh, `cat /etc/nginx/sites-available/${name}`);
    res.json({ ok: true, content: r.out });
  } catch (e) {
    res.json({ ok: false, msg: e.message });
  }
});

// 5. 保存 Nginx 配置并重启
app.post("/api/nginx/save", async (req, res) => {
  const { ssh, name, content } = req.body;
  if (!name || name.includes("..") || name.includes("/")) {
    return res.json({ ok: false, msg: "非法文件名" });
  }
  try {
    const b64 = Buffer.from(content || "").toString("base64");
    const cmd = `echo ${b64} | base64 -d > /etc/nginx/sites-available/${name} && ln -sf /etc/nginx/sites-available/${name} /etc/nginx/sites-enabled/ && nginx -t && systemctl restart nginx`;
    const r = await sshExec(ssh, cmd);
    res.json({ ok: true, log: r.out + r.errOut });
  } catch (e) {
    res.json({ ok: false, msg: e.message });
  }
});

// 6. 删除 Nginx 配置
app.post("/api/nginx/delete", async (req, res) => {
  const { ssh, name } = req.body;
  if (!name || name.includes("..") || name.includes("/")) {
    return res.json({ ok: false, msg: "非法文件名" });
  }
  try {
    const r = await sshExec(ssh, `rm -f /etc/nginx/sites-enabled/${name} /etc/nginx/sites-available/${name} && systemctl restart nginx`);
    res.json({ ok: true, log: r.out + r.errOut });
  } catch (e) {
    res.json({ ok: false, msg: e.message });
  }
});

// 7. 查看网站目录
app.post("/api/web/list", async (req, res) => {
  const { ssh, path } = req.body;
  if (!path || path.includes("..")) {
    return res.json({ ok: false, msg: "非法路径" });
  }
  try {
    const r = await sshExec(ssh, `ls -la "${path}"`);
    res.json({ ok: true, content: r.out });
  } catch (e) {
    res.json({ ok: false, msg: e.message });
  }
});

// 8. 保存网页文件
app.post("/api/web/save", async (req, res) => {
  const { ssh, path, content } = req.body;
  if (!path || path.includes("..")) {
    return res.json({ ok: false, msg: "非法路径" });
  }
  try {
    const dir = path.substring(0, path.lastIndexOf("/"));
    if (dir) await sshExec(ssh, `mkdir -p "${dir}"`);
    const b64 = Buffer.from(content || "").toString("base64");
    const r = await sshExec(ssh, `echo ${b64} | base64 -d > "${path}"`);
    res.json({ ok: true, log: r.out + r.errOut });
  } catch (e) {
    res.json({ ok: false, msg: e.message });
  }
});

// 9. 检测目录并初始化
app.post("/api/web/init_dir", async (req, res) => {
  const { ssh, dir, html } = req.body;
  if (!dir || dir.includes("..")) {
    return res.json({ ok: false, msg: "非法目录" });
  }
  try {
    await sshExec(ssh, `mkdir -p "${dir}"`);
    if (html) {
      const b64 = Buffer.from(html).toString("base64");
      await sshExec(ssh, `echo ${b64} | base64 -d > "${dir}/index.html"`);
    }
    const r = await sshExec(ssh, `chmod -R 755 "${dir}" && systemctl reload nginx`);
    res.json({ ok: true, log: "目录已检测/创建完成\n" + r.out + r.errOut });
  } catch (e) {
    res.json({ ok: false, msg: e.message });
  }
});

// 10. 上传文件
app.post("/api/web/upload", async (req, res) => {
  const { ssh, path, filename, content_base64 } = req.body;
  if (!path || path.includes("..") || !filename || filename.includes("..")) {
    return res.json({ ok: false, msg: "非法路径或文件名" });
  }
  try {
    await sshExec(ssh, `mkdir -p "${path}"`);
    const fullPath = `${path.replace(/\/$/, "")}/${filename}`;
    const r = await sshExec(ssh, `echo ${content_base64} | base64 -d > "${fullPath}"`);
    res.json({ ok: true, log: `已上传到 ${fullPath}\n` + r.out + r.errOut });
  } catch (e) {
    res.json({ ok: false, msg: e.message });
  }
});

const PORT = process.env.PORT || 3000;
app.listen(PORT, "0.0.0.0", () => console.log("SSH Panel API running on " + PORT));
