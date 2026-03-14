import "dotenv/config";
import express from "express";
import http from "http";
import https from "https";
import fs from "fs";
import helmet from "helmet";
import compression from "compression";
import cookieParser from "cookie-parser";
import escapeHtml from "escape-html";
import { Server } from "socket.io";
import multer from "multer";
import path from "path";
import { nanoid } from "nanoid";
import { initDB } from "./db.js";

const PORT       = Number(process.env.PORT       || 3004);
const HTTPS_PORT = Number(process.env.HTTPS_PORT || 3443);
const DEFAULT_ROOM  = process.env.DEFAULT_ROOM  || "general";
const UPLOAD_DIR    = process.env.UPLOAD_DIR    || "uploads";
const MAX_UPLOAD_MB = Number(process.env.MAX_UPLOAD_MB || 25);
const APP_NAME      = process.env.APP_NAME || "drdsh";

const ARAB_ROOMS = [
  {slug:"general",    title:"🌍 العامة"},
  {slug:"palestine",  title:"🇵🇸 فلسطين"},
  {slug:"jordan",     title:"🇯🇴 الأردن"},
  {slug:"syria",      title:"🇸🇾 سوريا"},
  {slug:"saudi",      title:"🇸🇦 السعودية"},
  {slug:"uae",        title:"🇦🇪 الإمارات"},
  {slug:"qatar",      title:"🇶🇦 قطر"},
  {slug:"kuwait",     title:"🇰🇼 الكويت"},
  {slug:"bahrain",    title:"🇧🇭 البحرين"},
  {slug:"oman",       title:"🇴🇲 عُمان"},
  {slug:"iraq",       title:"🇮🇶 العراق"},
  {slug:"lebanon",    title:"🇱🇧 لبنان"},
  {slug:"egypt",      title:"🇪🇬 مصر"},
  {slug:"libya",      title:"🇱🇾 ليبيا"},
  {slug:"tunisia",    title:"🇹🇳 تونس"},
  {slug:"algeria",    title:"🇩🇿 الجزائر"},
  {slug:"morocco",    title:"🇲🇦 المغرب"},
  {slug:"mauritania", title:"🇲🇷 موريتانيا"},
  {slug:"sudan",      title:"🇸🇩 السودان"},
  {slug:"yemen",      title:"🇾🇪 اليمن"}
];

const app = express();
app.use(helmet({contentSecurityPolicy:false, crossOriginEmbedderPolicy:false}));
app.use(compression());
app.use(cookieParser());
app.use(express.json({limit:'3mb'}));
app.use(express.static("public"));

const absUpload = path.resolve(process.cwd(), UPLOAD_DIR);
fs.mkdirSync(absUpload, {recursive:true});
app.use("/uploads", express.static(absUpload));

const {q} = initDB();

(function seedRooms(){
  const now = Date.now();
  for (const r of ARAB_ROOMS) if (!q.getRoom.get(r.slug)) q.createRoom.run(r.slug, r.title, 1, now);
})();

function norm(s, max=100){ return (s||"").toString().trim().slice(0, max); }
function formatBytes(b){
  if (b<1024) return b+' B';
  if (b<1048576) return (b/1024).toFixed(1)+' KB';
  return (b/1048576).toFixed(1)+' MB';
}

// Rate limit — rفع الملفات فقط
const ipRates = new Map();
function rateLimit(ip, limit=20, ms=60000){
  const now=Date.now(), r=ipRates.get(ip)||{c:0,s:now};
  if (now-r.s>ms){r.c=0;r.s=now;} r.c++;
  ipRates.set(ip,r); return r.c<=limit;
}

// ===== ROOM STATE =====
const roomUsers = new Map();

function usersIn(room){
  const map = roomUsers.get(room);
  if (!map) return [];
  return Array.from(map.entries()).map(([sid,d])=>({
    socketId:sid, name:d.name, gender:d.gender, guestId:d.guestId,
    mood:d.mood||null, avatarUrl:d.avatarUrl||null
  }));
}

function getRoomCounts(){
  const c={};
  for (const [slug,map] of roomUsers.entries()) c[slug]=map.size;
  return c;
}

function broadcastRoomCounts(){
  io.emit('room_counts', getRoomCounts());
}

// تحقق من تكرار الاسم في الغرفة وأضف رقماً مميزاً
function resolveUniqueName(desiredName, room, excludeSocketId=null){
  const map = roomUsers.get(room);
  if (!map) return desiredName;
  const taken = new Set(
    Array.from(map.entries())
      .filter(([sid]) => sid !== excludeSocketId)
      .map(([,d]) => d.name)
  );
  if (!taken.has(desiredName)) return desiredName;
  let i = 2;
  while (taken.has(`${desiredName}${i}`)) i++;
  return `${desiredName}${i}`;
}

// ===== MULTER =====
const upload = multer({
  storage: multer.diskStorage({
    destination:(_,__,cb)=>cb(null,absUpload),
    filename:(_,file,cb)=>cb(null,`${Date.now()}_${nanoid(10)}${path.extname(file.originalname)||''}`)
  }),
  limits:{fileSize:MAX_UPLOAD_MB*1024*1024},
  fileFilter:(_,file,cb)=>cb(null,/image|video|audio|pdf|msword|wordprocessingml|text|zip/.test(file.mimetype))
});

// ===== API =====
app.get("/api/rooms",(_,res)=>{
  const rooms = q.listRoomsAll.all();
  const counts = getRoomCounts();
  res.json({rooms: rooms.map(r=>({...r, online:counts[r.slug]||0}))});
});

app.post("/api/upload",(req,res,next)=>{
  if (!rateLimit(req.ip,20,60000)) return res.status(429).json({error:"RATE_LIMIT"});
  next();
}, upload.single("file"),(req,res)=>{
  if (!req.file) return res.status(400).json({error:"NO_FILE"});
  res.json({ok:true,url:`/uploads/${req.file.filename}`,mime:req.file.mimetype,
    size:req.file.size,sizeStr:formatBytes(req.file.size),name:req.file.originalname});
});

app.get("/api/dm/recent",(req,res)=>{
  const conv=norm(req.query.conv||'',500);
  const limit=Math.min(parseInt(req.query.limit)||80,200);
  if (!conv) return res.json({items:[]});
  res.json({items:q.recentDm.all(conv,limit).reverse()});
});

// Profile GET
app.get("/api/profile/:guestId",(req,res)=>{
  const p = q.getProfile.get(req.params.guestId.trim());
  if (!p) return res.status(404).json({error:"NOT_FOUND"});
  res.json(p);
});

// Profile POST — بدون rate limit مشدد
app.post("/api/profile",(req,res)=>{
  const {guestId,name,gender,bio,country,age,interests,social_fb,social_ig,social_tw,mood} = req.body;
  if (!guestId || !name){
    return res.status(400).json({error:"MISSING_FIELDS",guestId:!!guestId,name:!!name});
  }
  const now   = Date.now();
  const gid   = String(guestId).trim().slice(0,64);
  const uname = escapeHtml(String(name).trim().slice(0,50));

  const existing = q.getProfile.get(gid);
  try {
    q.upsertProfile.run(
      gid, uname, gender==='f'?'f':'m',
      existing?.avatar_url||null,
      existing?.cover_url||null,
      escapeHtml(norm(bio||'',300)),
      escapeHtml(norm(country||'',60)),
      age ? Math.min(Math.max(parseInt(age)||0,0),120) : null,
      escapeHtml(norm(interests||'',200)),
      escapeHtml(norm(social_fb||'',100)),
      escapeHtml(norm(social_ig||'',100)),
      escapeHtml(norm(social_tw||'',100)),
      escapeHtml(norm(mood||'',100)),
      existing?.created_at||now,
      now
    );
    const saved = q.getProfile.get(gid);
    console.log(`✅ Profile saved: ${gid} → ${uname}`);
    res.json({ok:true, profile:saved});
  } catch(e){
    console.error('❌ upsertProfile error:', e.message);
    res.status(500).json({error:'DB_ERROR', msg:e.message});
  }
});

// Avatar upload
app.post("/api/profile/avatar",(req,res,next)=>{
  if (!rateLimit(req.ip,10,60000)) return res.status(429).json({error:"RATE_LIMIT"});
  next();
}, upload.single("file"),(req,res)=>{
  if (!req.file) return res.status(400).json({error:"NO_FILE"});
  if (!req.body.guestId) return res.status(400).json({error:"NO_GUEST_ID"});
  if (!req.file.mimetype.startsWith('image/')) return res.status(400).json({error:"NOT_IMAGE"});
  const url=`/uploads/${req.file.filename}`;
  q.updateAvatar.run(url, Date.now(), String(req.body.guestId).trim().slice(0,64));
  res.json({ok:true,url});
});

// Cover upload
app.post("/api/profile/cover",(req,res,next)=>{
  if (!rateLimit(req.ip,10,60000)) return res.status(429).json({error:"RATE_LIMIT"});
  next();
}, upload.single("file"),(req,res)=>{
  if (!req.file) return res.status(400).json({error:"NO_FILE"});
  if (!req.body.guestId) return res.status(400).json({error:"NO_GUEST_ID"});
  if (!req.file.mimetype.startsWith('image/')) return res.status(400).json({error:"NOT_IMAGE"});
  const url=`/uploads/${req.file.filename}`;
  q.updateCover.run(url, Date.now(), String(req.body.guestId).trim().slice(0,64));
  res.json({ok:true,url});
});

app.get("/health",(_,res)=>res.json({ok:true,name:APP_NAME,uptime:process.uptime()}));

// ===== AUTH APIS =====
import { createHash } from "crypto";
function hashPwd(p){ return createHash('sha256').update(p+'drdsh_salt_2024').digest('hex'); }

// تسجيل حساب جديد
app.post("/api/register",(req,res)=>{
  if (!rateLimit(req.ip,5,60000)) return res.status(429).json({error:"RATE_LIMIT"});
  const {username, password, gender} = req.body;
  if (!username||!password) return res.status(400).json({error:"MISSING_FIELDS"});
  if (username.length<3||username.length>30) return res.status(400).json({error:"USERNAME_LENGTH"});
  if (password.length<6) return res.status(400).json({error:"PASSWORD_SHORT"});
  if (!/^[\u0600-\u06FFa-zA-Z0-9_\-. ]+$/.test(username)) return res.status(400).json({error:"USERNAME_INVALID"});

  const existing = q.getAccountByUsername.get(username.trim());
  if (existing) return res.status(409).json({error:"USERNAME_TAKEN"});

  const gid = 'acc_' + nanoid(20);
  const now = Date.now();
  try {
    q.createAccount.run(username.trim(), hashPwd(password), gender==='f'?'f':'m', gid, now);
    q.upsertProfile.run(gid, username.trim(), gender==='f'?'f':'m', null,null,null,null,null,null,null,null,null,null, now, now);
    res.json({ok:true, guestId:gid, username:username.trim(), gender:gender==='f'?'f':'m'});
  } catch(e){
    console.error('register error:', e.message);
    res.status(500).json({error:"DB_ERROR"});
  }
});

// تسجيل دخول بحساب
app.post("/api/login",(req,res)=>{
  if (!rateLimit(req.ip,10,60000)) return res.status(429).json({error:"RATE_LIMIT"});
  const {username, password} = req.body;
  if (!username||!password) return res.status(400).json({error:"MISSING_FIELDS"});
  const acc = q.getAccountByUsername.get(username.trim());
  if (!acc||acc.password!==hashPwd(password)) return res.status(401).json({error:"WRONG_CREDENTIALS"});
  const prof = q.getProfile.get(acc.guest_id);

  // طرد الجهاز القديم إن كان متصلاً بنفس الـ guestId
  for (const [, map] of roomUsers.entries()) {
    for (const [sid, data] of map.entries()) {
      if (data.guestId === acc.guest_id) {
        const oldSocket = io.sockets.sockets.get(sid);
        if (oldSocket) {
          oldSocket.emit('force_logout', {
            msg: `⚠️ تم تسجيل دخول حسابك من جهاز آخر. سيتم تسجيل خروجك تلقائياً.`
          });
          setTimeout(() => oldSocket.disconnect(true), 2000);
        }
      }
    }
  }

  res.json({ok:true, guestId:acc.guest_id, username:acc.username, gender:acc.gender, profile:prof||null});
});

// ===== SOCKET.IO =====
const httpServer = http.createServer(app);
const io = new Server(httpServer,{
  cors:{origin:'*'}, pingTimeout:30000, pingInterval:10000, maxHttpBufferSize:1e6
});

const msgRates = new Map();
function checkMsgRate(sid){
  const now=Date.now(),r=msgRates.get(sid)||{c:0,s:now};
  if(now-r.s>5000){r.c=0;r.s=now;} r.c++;
  msgRates.set(sid,r); return r.c<=10;
}

io.on("connection", socket=>{

  // ---- JOIN ----
  socket.on("join",({guestName,roomSlug,gender,guestId})=>{
    const room = norm(roomSlug)||DEFAULT_ROOM;
    if (!q.getRoom.get(room)) return socket.emit('error',{msg:'الغرفة غير موجودة'});

    // غادر الغرفة القديمة
    if (socket.data?.joined && socket.data.room!==room){
      const old=socket.data.room;
      socket.leave(old);
      const m=roomUsers.get(old);
      if(m){m.delete(socket.id); if(!m.size) roomUsers.delete(old);}
      io.to(old).emit("users",{users:usersIn(old)});
      socket.to(old).emit("system",{text:`- ${socket.data.name}`});
    }

    const gid = String(guestId||nanoid(16)).trim().slice(0,64);
    const rawName = escapeHtml(norm(guestName)||"زائر");

    // حل تعارض الأسماء — أضف رقم إذا الاسم مكرر في الغرفة
    const uniqueName = resolveUniqueName(rawName, room, socket.data?.joined ? socket.id : null);

    const prof = q.getProfile.get(gid);

    socket.data = {
      room, name:uniqueName, gender:gender==='f'?'f':'m',
      guestId:gid, joined:true, joinedAt:Date.now(),
      mood:prof?.mood||null, avatarUrl:prof?.avatar_url||null
    };

    // أنشئ/حدّث البروفايل تلقائياً عند الدخول
    const now=Date.now();
    q.upsertProfile.run(
      gid, uniqueName, gender==='f'?'f':'m',
      prof?.avatar_url||null, prof?.cover_url||null,
      prof?.bio||null, prof?.country||null, prof?.age||null,
      prof?.interests||null, prof?.social_fb||null,
      prof?.social_ig||null, prof?.social_tw||null,
      prof?.mood||null, prof?.created_at||now, prof?.updated_at||now
    );

    socket.join(room);
    if (!roomUsers.has(room)) roomUsers.set(room, new Map());
    roomUsers.get(room).set(socket.id, socket.data);

    socket.emit("init",{
      room:{slug:room, title:q.getRoom.get(room).title},
      users:usersIn(room),
      assignedName: uniqueName  // أرجع الاسم المُعيَّن للعميل
    });
    socket.to(room).emit("system",{text:`انضم ${uniqueName}`});
    io.to(room).emit("users",{users:usersIn(room)});
    broadcastRoomCounts();
  });

  // ---- MESSAGE ----
  socket.on("message",text=>{
    if (!socket.data?.joined) return;
    if (!checkMsgRate(socket.id)) return socket.emit('error',{msg:'أنت ترسل بسرعة'});
    const t=escapeHtml(norm(text,1000));
    if (!t) return;
    io.to(socket.data.room).emit("message",{
      sender:socket.data.name, gender:socket.data.gender,
      guestId:socket.data.guestId, avatarUrl:socket.data.avatarUrl,
      text:t, time:Date.now()
    });
  });

  socket.on("typing",()=>{
    if (!socket.data?.joined) return;
    socket.to(socket.data.room).emit("typing",{name:socket.data.name});
  });

  // ---- DM ----
  socket.on("dm",({to,msg})=>{
    if (!socket.data?.joined) return;
    if (!checkMsgRate(socket.id)) return;
    const roomMap=roomUsers.get(socket.data.room);
    if (!roomMap||!roomMap.has(to)||to===socket.id) return;
    let pMsg;
    if (msg?.type==="media"){
      if (!["/uploads/","/stickers/","/emoji/"].some(p=>msg.url?.startsWith(p))) return;
      pMsg={type:"media",url:msg.url,mime:msg.mime||"application/octet-stream",
        name:escapeHtml(norm(msg.name||"ملف",200)),size:Number(msg.size)||0};
    } else {
      const t=escapeHtml(norm(msg?.text||'',500));
      if (!t) return;
      pMsg={type:"text",text:t};
    }
    const toInfo=roomMap.get(to);
    const fromId=`guest:${socket.data.guestId}`;
    const toId=`guest:${toInfo.guestId}`;
    const ckey=[fromId,socket.data.name,toId,toInfo.name].sort().join(":");
    const payload={
      from:{socketId:socket.id,name:socket.data.name,gender:socket.data.gender,guestId:socket.data.guestId,avatarUrl:socket.data.avatarUrl},
      to:{socketId:to,name:toInfo.name}, msg:pMsg, time:Date.now(), conv:ckey
    };
    try{q.saveDm.run(ckey,fromId,toId,socket.data.name,toInfo.name,pMsg.type,pMsg.text||null,pMsg.url||null,pMsg.mime||null,payload.time,0);}catch(e){console.error(e);}
    io.to(to).emit("dm",payload);
    socket.emit("dm",payload);
  });

  socket.on("mark_read",({convKey,fromPeer})=>{
    if (!socket.data?.joined) return;
    try{q.updateStatus.run(convKey,`guest:${socket.data.guestId}`); io.to(fromPeer).emit("dm_read",{convKey,reader:socket.data.name});}catch{}
  });

  // تحديث الحالة مباشرة
  socket.on("update_mood",({mood})=>{
    if (!socket.data?.joined) return;
    socket.data.mood=escapeHtml(norm(mood||'',100));
    const map=roomUsers.get(socket.data.room);
    if(map) map.set(socket.id,socket.data);
    io.to(socket.data.room).emit("users",{users:usersIn(socket.data.room)});
  });

  // تحديث الصورة مباشرة
  socket.on("update_avatar",({avatarUrl})=>{
    if (!socket.data?.joined) return;
    if (!avatarUrl?.startsWith('/uploads/')) return;
    socket.data.avatarUrl=avatarUrl;
    const map=roomUsers.get(socket.data.room);
    if(map) map.set(socket.id,socket.data);
    io.to(socket.data.room).emit("users",{users:usersIn(socket.data.room)});
  });

  // بث تحديثات البروفايل
  socket.on("profile_change",({guestId,changes})=>{
    if (!socket.data?.joined) return;
    if (guestId!==socket.data.guestId) return;
    socket.to(socket.data.room).emit("profile_updated",{guestId,changes});
  });

  // WebRTC
  function relay(ev,to,data){const t=io.sockets.sockets.get(to); if(t) t.emit(ev,{from:socket.id,...data});}
  socket.on("call-user",    ({to,offer})     =>relay("incoming-call",to,{fromName:socket.data?.name||"?",offer}));
  socket.on("answer-call",  ({to,answer})    =>relay("call-answered",to,{answer}));
  socket.on("ice-candidate",({to,candidate}) =>relay("ice-candidate",to,{candidate}));
  socket.on("reject-call",  ({to})           =>relay("call-rejected",to,{}));
  socket.on("end-call",     ({to})           =>relay("call-ended",to,{}));

  socket.on("disconnect",()=>{
    if (!socket.data?.joined) return;
    msgRates.delete(socket.id);
    const room=socket.data.room;
    const map=roomUsers.get(room);
    if(map){map.delete(socket.id); if(!map.size) roomUsers.delete(room);}
    socket.to(room).emit("system",{text:`غادر ${socket.data.name}`});
    io.to(room).emit("users",{users:usersIn(room)});
    broadcastRoomCounts();
  });
});

// ===== START =====
httpServer.listen(PORT,'0.0.0.0',()=>console.log(`\n✅ ${APP_NAME} → http://0.0.0.0:${PORT}`));
try {
  const pairs=[{key:'./168_65_7_2-key.pem',cert:'./168_65_7_2.pem'},{key:'./192.168.65.7-key.pem',cert:'./192.168.65.7.pem'}];
  const pair=pairs.find(p=>fs.existsSync(p.key)&&fs.existsSync(p.cert));
  if(pair){
    const srv=https.createServer({key:fs.readFileSync(pair.key),cert:fs.readFileSync(pair.cert)},app);
    srv.listen(HTTPS_PORT,'0.0.0.0',()=>console.log(`✅ HTTPS → https://0.0.0.0:${HTTPS_PORT}`));
  } else console.log('⚠️  HTTPS غير متاح');
} catch(e){console.log('⚠️  HTTPS:',e.message);}
