import Database from "better-sqlite3";

export function initDB(file = "drdsh.sqlite") {
  const db = new Database(file);
  db.pragma("journal_mode = WAL");
  db.pragma("foreign_keys = ON");
  db.pragma("synchronous = NORMAL");

  db.exec(`
    CREATE TABLE IF NOT EXISTS rooms (
      id INTEGER PRIMARY KEY, slug TEXT UNIQUE NOT NULL,
      title TEXT NOT NULL, is_public INTEGER DEFAULT 1, created_at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS accounts (
      id         INTEGER PRIMARY KEY,
      username   TEXT UNIQUE NOT NULL,
      password   TEXT NOT NULL,
      gender     TEXT NOT NULL DEFAULT 'm',
      guest_id   TEXT UNIQUE NOT NULL,
      created_at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS dm_messages (
      id INTEGER PRIMARY KEY, conv_key TEXT NOT NULL,
      from_id TEXT NOT NULL, to_id TEXT NOT NULL,
      from_name TEXT NOT NULL, to_name TEXT NOT NULL,
      msg_type TEXT NOT NULL DEFAULT 'text',
      text TEXT, url TEXT, mime TEXT,
      time INTEGER NOT NULL, status INTEGER NOT NULL DEFAULT 0
    );
    CREATE TABLE IF NOT EXISTS profiles (
      guest_id   TEXT PRIMARY KEY, name TEXT NOT NULL,
      gender     TEXT NOT NULL DEFAULT 'm',
      avatar_url TEXT, cover_url TEXT, bio TEXT,
      country TEXT, age INTEGER, interests TEXT,
      social_fb TEXT, social_ig TEXT, social_tw TEXT,
      mood TEXT, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_dm_conv_time ON dm_messages(conv_key, time);
    CREATE INDEX IF NOT EXISTS idx_dm_status    ON dm_messages(conv_key, status);
  `);

  const q = {
    createRoom:   db.prepare("INSERT OR IGNORE INTO rooms(slug,title,is_public,created_at) VALUES(?,?,?,?)"),
    getRoom:      db.prepare("SELECT * FROM rooms WHERE slug=?"),
    listRoomsAll: db.prepare("SELECT slug,title FROM rooms ORDER BY id ASC"),

    // Accounts
    createAccount: db.prepare("INSERT INTO accounts(username,password,gender,guest_id,created_at) VALUES(?,?,?,?,?)"),
    getAccountByUsername: db.prepare("SELECT * FROM accounts WHERE username=?"),
    getAccountByGuestId:  db.prepare("SELECT * FROM accounts WHERE guest_id=?"),

    saveDm: db.prepare(`INSERT INTO dm_messages(conv_key,from_id,to_id,from_name,to_name,msg_type,text,url,mime,time,status) VALUES(?,?,?,?,?,?,?,?,?,?,?)`),
    recentDm: db.prepare(`SELECT from_id,to_id,from_name,to_name,msg_type,text,url,mime,time,status FROM dm_messages WHERE conv_key=? ORDER BY time DESC LIMIT ?`),
    updateStatus: db.prepare(`UPDATE dm_messages SET status=1 WHERE conv_key=? AND from_id!=? AND status=0`),

    upsertProfile: db.prepare(`
      INSERT INTO profiles(guest_id,name,gender,avatar_url,cover_url,bio,country,age,interests,social_fb,social_ig,social_tw,mood,created_at,updated_at)
      VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
      ON CONFLICT(guest_id) DO UPDATE SET
        name=excluded.name, gender=excluded.gender,
        avatar_url=COALESCE(excluded.avatar_url,avatar_url),
        cover_url=COALESCE(excluded.cover_url,cover_url),
        bio=excluded.bio, country=excluded.country,
        age=excluded.age, interests=excluded.interests,
        social_fb=excluded.social_fb, social_ig=excluded.social_ig,
        social_tw=excluded.social_tw, mood=excluded.mood,
        updated_at=excluded.updated_at`),

    getProfile:   db.prepare("SELECT * FROM profiles WHERE guest_id=?"),
    updateAvatar: db.prepare("UPDATE profiles SET avatar_url=?,updated_at=? WHERE guest_id=?"),
    updateCover:  db.prepare("UPDATE profiles SET cover_url=?,updated_at=? WHERE guest_id=?"),
  };

  return { db, q };
}
