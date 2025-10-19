/**
 * index.js — Gabungan final
 *
 * Install:
 *   npm install @whiskeysockets/baileys nodemailer qrcode-terminal pino
 *
 * Env / Replit Secrets:
 *   EMAIL_USER    -> yourmail@gmail.com
 *   EMAIL_PASS    -> app password (for gmail)
 *   EMAIL_HOST    -> smtp.gmail.com
 *   EMAIL_PORT    -> 465
 *   EMAIL_SECURE  -> true
 *
 * Lalu jalankan:
 *   node index.js
 *
 * Untuk pairing (tanpa QR):
 * - Perhatikan console, akan muncul PAIRING CODE.
 * - Di HP (nomor yang ingin ditautkan): WhatsApp -> Perangkat tertaut -> Tautkan perangkat -> Masukkan kode.
 */

import makeWASocket, {
  DisconnectReason,
  useSingleFileAuthState,
  fetchLatestBaileysVersion,
  makeInMemoryStore,
  jidNormalizedUser,
} from "@whiskeysockets/baileys";
import { Boom } from "@hapi/boom";
import * as fs from "fs";
import qrcode from "qrcode-terminal";
import nodemailer from "nodemailer";
import P from "pino";

// ---------- Konfigurasi ----------
const AUTH_FILE = "./auth_info_multi.json";
const BOT_NAME = "📡 GZX Report Bot";
const { state, saveState } = useSingleFileAuthState(AUTH_FILE);
const store = makeInMemoryStore({ logger: P().child({ level: "silent" }) });

// Email transporter (pakai env)
const transporter = nodemailer.createTransport({
  host: process.env.EMAIL_HOST || "smtp.gmail.com",
  port: Number(process.env.EMAIL_PORT || 465),
  secure: (process.env.EMAIL_SECURE ?? "true") === "true",
  auth: {
    user: process.env.EMAIL_USER,
    pass: process.env.EMAIL_PASS,
  },
});

// Untuk simpan status user sementara
const pendingSteps = new Map(); // { jid: { step, type, email?, nomor?, link? } }

// helper: send email (simple)
async function sendEmail(to, subject, message) {
  if (!process.env.EMAIL_USER || !process.env.EMAIL_PASS) {
    throw new Error("EMAIL_USER or EMAIL_PASS not configured in env");
  }

  const mailOptions = {
    from: process.env.EMAIL_USER,
    to,
    subject,
    text: message,
    html: `<p>${message}</p>`,
  };

  return transporter.sendMail(mailOptions);
}

// ---------------------- Main Function ----------------------
async function startSock() {
  try {
    const { version } = await fetchLatestBaileysVersion().catch(() => ({ version: [2, 2204, 6] }));
    const sock = makeWASocket.default({
      logger: P({ level: "silent" }),
      printQRInTerminal: false,
      auth: state,
      version,
    });

    // bind store (optional)
    store.bind(sock.ev);
    // save creds
    sock.ev.on("creds.update", saveState);

    // connection update (pairing code, qr fallback, reconnect)
    sock.ev.on("connection.update", (update) => {
      try {
        const { connection, lastDisconnect, qr, pairingCode, pairing } = update;
        const code = pairingCode || (pairing && pairing.code);

        if (code) {
          console.log("────────────────────────────────────────");
          console.log("🔗 PAIRING CODE — masukkan ini di WhatsApp:");
          console.log(`👉  ${code}`);
          console.log("");
          console.log("Langkah:");
          console.log("1) Buka WhatsApp di HP (nomor yang ingin ditautkan).");
          console.log("2) Menu: Perangkat tertaut -> Tautkan perangkat -> Masukkan kode.");
          console.log("3) Ketik kode di atas. Tunggu sambungan.");
          console.log("────────────────────────────────────────");
        }

        if (qr) {
          console.log("📲 QR tersedia sebagai fallback. Scan QR jika perlu:");
          qrcode.generate(qr, { small: true });
        }

        if (connection === "open") {
          console.log(`✅ ${BOT_NAME} terhubung. Siap menerima perintah (.menu, .report-nomor, .report-group).`);
        }

        if (connection === "close") {
          const shouldReconnect = (lastDisconnect?.error && (lastDisconnect.error.output?.statusCode !== DisconnectReason.loggedOut));
          console.log("❌ Koneksi ditutup. Reconnect:", Boolean(shouldReconnect));
          if (shouldReconnect) {
            setTimeout(() => startSock().catch(console.error), 2000);
          } else {
            console.log("🔒 Ter-logout — hapus auth file untuk login ulang.");
          }
        }
      } catch (e) {
        console.error("connection.update handler error:", e);
      }
    });

    // pesan masuk
    sock.ev.on("messages.upsert", async (msgUp) => {
      try {
        const m = msgUp.messages[0];
        if (!m || !m.message || m.key.fromMe) return;

        const sender = jidNormalizedUser(m.key.remoteJid);
        const text =
          m.message.conversation ||
          m.message.extendedTextMessage?.text ||
          m.message.imageMessage?.caption ||
          "";
        if (!text) return;

        const trimmed = text.trim();
        console.log(`[${sender}] ${trimmed}`);

        // flow if user in pendingSteps
        if (pendingSteps.has(sender)) {
          const flow = pendingSteps.get(sender);
          const reply = trimmed;

          // Step 1: got email
          if (flow.step === 1) {
            flow.email = reply;
            flow.step = 2;
            if (flow.type === "nomor") {
              await sock.sendMessage(sender, { text: "📞 Masukkan *nomor WhatsApp* yang ingin kamu laporkan (contoh: 628123456789):" });
            } else if (flow.type === "group") {
              await sock.sendMessage(sender, { text: "🔗 Kirim *link grup WhatsApp* yang ingin kamu report:" });
            }
            pendingSteps.set(sender, flow);
            return;
          }

          // Step 2: final data -> build message & send email
          if (flow.step === 2) {
            let message = "";
            if (flow.type === "nomor") {
              // NOTE: using user's provided English report text from your merged snippet
              const nomor = reply.replace(/\D/g, "");
              message = `Hello WhatsApp team, I want to report my number that was stolen by a hacker, the number is: ${nomor}, please deactivate it immediately, I'm afraid he will contact my colleagues, I'm willing to lose the number. I'm afraid he will spread the contacts of my beloved family. Please deactivate it, thank you.`;
            } else if (flow.type === "group") {
              // NOTE: keep the user-provided text; be mindful of content policy when using it
              message = `I want to report about haram sales, I have been using this WhatsApp application for a long time because it makes me comfortable & has cool features, but a group selling various haram goods has ruined my happiness. The group link is: ${reply}. This group sells drugs, bombs, weapons, powerful drugs for penises, women's sex toys for rent, human organs and many other haram goods. Please Ban This Haram Group If It Continues We Will Report The WhatsApp Application So It Will Be Banned By All Platforms.`;
            }

            try {
              await sendEmail(flow.email, `Laporan ${flow.type} dari ${BOT_NAME}`, message);
              await sock.sendMessage(sender, {
                text: `✅ Laporan berhasil dikirim ke *${flow.email}*\n\n📩 Isi pesan:\n${message}`,
              });
            } catch (e) {
              console.error("sendEmail error:", e);
              await sock.sendMessage(sender, { text: `❌ Gagal mengirim email: ${e?.message ?? e}` });
            }

            pendingSteps.delete(sender);
            return;
          }
        }

        // commands
        if (trimmed === ".menu") {
          const menu = [
            "✨ *MENU UTAMA* ✨",
            "",
            "1️⃣ *.report-nomor* — Kirim pesan report nomor ke email tujuan",
            "2️⃣ *.report-group* — Kirim pesan report grup ke email tujuan",
            "",
            "💡 Cara pakai:",
            "• Ketik salah satu perintah di atas",
            "• Bot akan minta email tujuan",
            "• Lalu isi nomor atau link grup",
            "",
            `🤖 ${BOT_NAME}`,
          ].join("\n");
          await sock.sendMessage(sender, { text: menu });
          return;
        }

        if (trimmed === ".report-nomor") {
          pendingSteps.set(sender, { step: 1, type: "nomor" });
          await sock.sendMessage(sender, { text: "📧 Masukkan *email WhatsApp Support* (contoh: support@whatsapp.com):" });
          return;
        }

        if (trimmed === ".report-group") {
          pendingSteps.set(sender, { step: 1, type: "group" });
          await sock.sendMessage(sender, { text: "📧 Masukkan *email WhatsApp Support* (contoh: support@whatsapp.com):" });
          return;
        }

        // unknown command fallback
        if (trimmed.startsWith(".")) {
          await sock.sendMessage(sender, { text: "❓ Perintah tidak dikenali. Ketik *.menu* untuk melihat daftar perintah." });
        }
      } catch (err) {
        console.error("messages.upsert handler error:", err);
      }
    });

    return sock;
  } catch (err) {
    console.error("Failed to start sock:", err);
    process.exit(1);
  }
}

// start
startSock().catch(console.error);