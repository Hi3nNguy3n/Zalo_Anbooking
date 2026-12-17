// Kết nối Zalo CHỈ ĐỌC. Không gọi sendMessage / sendSeenEvent / sendDeliveredEvent / reaction.
import { Zalo, ThreadType, LoginQRCallbackEventType } from "zca-js";
import fs from "fs";

const USER_AGENT =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/125.0.0.0 Safari/537.36";

export function toRecord(message) {
  const d = message.data;
  let text = d.content;
  if (typeof text !== "string") {
    const c = d.content || {};
    text = [`[${d.msgType}]`, c.title, c.description, c.href].filter(Boolean).join(" ");
  }
  return {
    id: String(d.msgId),
    groupId: String(message.threadId),
    senderId: String(d.uidFrom),
    sender: message.isSelf ? "Tôi" : d.dName || String(d.uidFrom),
    ts: Number(d.ts),
    text,
  };
}

// Tin ghim (boardType 2) và ghi chú (boardType 1) của nhóm; bỏ qua bình chọn
export function toPin(item, groupId) {
  if (item.boardType !== 1 && item.boardType !== 2) return null;
  const d = item.data;
  const p = d.params || {};
  const kind = item.boardType === 2 ? "Tin ghim" : "Ghi chú";
  const body = [p.title, p.description, p.href].filter((v) => typeof v === "string" && v).join(" ");
  return {
    id: `pin-${d.id}-${d.editTime || d.createTime}`,
    groupId,
    senderId: String(p.senderUid || d.creatorId || ""),
    sender: p.senderName || kind,
    ts: Number(d.createTime),
    text: `[${kind}] ${body || "(không có chữ)"}`,
    sourceId: p.global_msg_id ? String(p.global_msg_id) : "",
  };
}

// Tin đính kèm khi đồng bộ có content rỗng hoặc JSON, thông tin nằm ở meta.attachs
export function syncedText(m) {
  let text = String(m.content || "");
  let attachs = m.meta?.attachs || [];
  if (text.startsWith("{")) {
    try {
      attachs = [JSON.parse(text), ...attachs];
      text = "";
    } catch {
      // chữ thường bắt đầu bằng "{"
    }
  }
  const parts = attachs.map((a) => {
    const info = [...new Set([a.title, a.description, a.href || a.thumb].filter(Boolean))].join(" ");
    return info && `[đính kèm] ${info}`;
  });
  return [text, ...new Set(parts)].filter(Boolean).join("\n") || "[đính kèm]";
}

export function createZalo({ sessionFile, onMessage, ZaloClass = Zalo }) {
  const state = { status: "logged_out", qr: null, detail: "" };
  let api = null;
  let generation = 0; // tăng khi đăng xuất/đăng nhập lại để bỏ qua callback cũ

  const set = (status, detail = "", qr = null) => Object.assign(state, { status, detail, qr });
  const newClient = () => new ZaloClass({ selfListen: true, checkUpdate: false, logging: false });

  function listen(gen) {
    const { listener } = api;
    const handle = (m) => {
      if (gen === generation && m.type === ThreadType.Group) onMessage(toRecord(m));
    };
    listener.on("message", handle);
    listener.on("old_messages", (list) => list.forEach(handle));
    // Có cipher_key nghĩa là kênh đã sẵn sàng: xin lại tin nhóm gần đây
    listener.on("cipher_key", () => listener.requestOldMessages(ThreadType.Group));
    listener.on("connected", () => gen === generation && set("online"));
    listener.on("disconnected", (code) => gen === generation && set("reconnecting", `Mất kết nối (mã ${code})`));
    listener.on("closed", (code) => {
      if (gen !== generation) return;
      set("error", code === 3000 ? "Tài khoản đang mở Zalo Web ở nơi khác. Đóng nó rồi bấm Kết nối lại." : `Kết nối đã đóng (mã ${code})`);
    });
    listener.on("error", () => {});
    listener.start({ retryOnClose: true });
  }

  async function run(login) {
    const gen = ++generation;
    api?.listener.stop();
    api = null;
    set("connecting");
    try {
      const result = await login(gen);
      if (gen !== generation) return;
      api = result;
      listen(gen);
    } catch (err) {
      if (gen === generation) set("error", String(err.message || err));
    }
  }

  return {
    state,
    hasSession: () => fs.existsSync(sessionFile),
    resume() {
      if (!fs.existsSync(sessionFile)) return Promise.resolve();
      return run(() => newClient().login(JSON.parse(fs.readFileSync(sessionFile, "utf-8"))));
    },
    loginQR() {
      return run((gen) =>
        newClient().loginQR({ userAgent: USER_AGENT }, (event) => {
          if (gen !== generation) return event.actions?.abort();
          switch (event.type) {
            case LoginQRCallbackEventType.QRCodeGenerated:
              set("qr", "Mở Zalo trên điện thoại và quét mã này", event.data.image);
              break;
            case LoginQRCallbackEventType.QRCodeExpired:
              event.actions.retry();
              break;
            case LoginQRCallbackEventType.QRCodeScanned:
              set("scanned", `Đã quét bởi ${event.data.display_name}. Xác nhận trên điện thoại.`);
              break;
            case LoginQRCallbackEventType.QRCodeDeclined:
              set("error", "Đăng nhập bị từ chối trên điện thoại.");
              event.actions.abort();
              break;
            case LoginQRCallbackEventType.GotLoginInfo: {
              const { cookie, imei, userAgent } = event.data;
              fs.writeFileSync(sessionFile, JSON.stringify({ cookie, imei, userAgent }), { mode: 0o600 });
              break;
            }
          }
        })
      );
    },
    logout() {
      generation++;
      api?.listener.stop();
      api = null;
      fs.rmSync(sessionFile, { force: true });
      set("logged_out");
    },
    async groups() {
      if (!api) throw new Error("Chưa đăng nhập Zalo");
      const ids = Object.keys((await api.getAllGroups()).gridVerMap);
      const out = [];
      for (let i = 0; i < ids.length; i += 50) {
        const info = (await api.getGroupInfo(ids.slice(i, i + 50))).gridInfoMap;
        for (const [id, g] of Object.entries(info)) out.push({ id, name: g.name, members: g.totalMember });
      }
      return out.sort((a, b) => a.name.localeCompare(b.name, "vi"));
    },
    // Lấy tin cũ từ kho đám mây của Zalo, mỗi trang tối đa 50 tin
    async history(groupId, pages) {
      if (!api) throw new Error("Chưa đăng nhập Zalo");
      const out = [];
      let cursor, isOld;
      for (let i = 0; i < pages; i++) {
        let page;
        try {
          page = await api.getCloudMessage(groupId, cursor, { isOld });
        } catch (err) {
          if (err.code === -69) break; // hết tin để tải
          throw err;
        }
        out.push(...page.groupMsgs.map((m) => ({ ...toRecord(m), groupId })));
        if (!page.hasMore || page.lastMsgId === cursor) break;
        cursor = page.lastMsgId;
        isOld = page.isOld;
      }
      return out;
    },
    async pins(groupId) {
      if (!api) throw new Error("Chưa đăng nhập Zalo");
      const out = [];
      for (let page = 1; page <= 5; page++) {
        const { items } = await api.getListBoard({ page, count: 20 }, groupId);
        out.push(...items.map((item) => toPin(item, groupId)).filter(Boolean));
        if (items.length < 20) break;
      }
      return out;
    },
    // Đồng bộ từ điện thoại (người dùng phải xác nhận). Zalo gửi về mọi hội thoại,
    // ở đây chỉ giữ các nhóm được theo dõi, phần còn lại bỏ ngay.
    async sync(groupIds, days, onProgress) {
      if (!api || state.status !== "online") throw new Error("Zalo chưa kết nối");
      const from = Date.now() - days * 86_400_000;
      const { conversations } = await api.syncMessages({ from, onProgress });
      const wanted = conversations.filter((c) => c.type === ThreadType.Group && groupIds.includes(c.threadId));
      const own = String(api.getOwnId());
      const senders = [...new Set(wanted.flatMap((c) => c.messages.map((m) => m.uidFrom)).filter((id) => id && id !== own))];
      const names = {};
      for (let i = 0; i < senders.length; i += 100) {
        try {
          const { profiles } = await api.getGroupMembersInfo(senders.slice(i, i + 100));
          for (const [id, p] of Object.entries(profiles)) names[id.replace(/_0$/, "")] = p.displayName || p.zaloName;
        } catch {
          // thiếu tên thì hiển thị mã người gửi
        }
      }
      return wanted.flatMap((c) =>
        c.messages.map((m) => ({
          id: m.msgId !== "0" ? String(m.msgId) : `c${m.cliMsgId}`,
          groupId: c.threadId,
          senderId: String(m.uidFrom || ""),
          sender: m.uidFrom === own ? "Tôi" : names[m.uidFrom] || m.uidFrom || "?",
          ts: Number(m.ts),
          text: syncedText(m),
        }))
      );
    },
    refreshOld() {
      if (state.status === "online") api.listener.requestOldMessages(ThreadType.Group);
    },
  };
}
