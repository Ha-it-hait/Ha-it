// 아몰랑아일랜드 실시간 서버 — Cloudflare Worker + Durable Object (WebSocket Hibernation)
// - Island: 섬(방) 하나당 정원 CAP명. 상태 중계 + 채팅(최근 50개만 보관) + 수조 구경 요청 중계
// - Vault : 아이디/비밀번호 계정과 저장 데이터 (전체 섬 공용, 인스턴스 1개)
import { DurableObject } from 'cloudflare:workers';

const CAP = 40;          // 섬 하나 정원
const MAX_ISLANDS = 30;  // 섬 개수 상한
// 채팅 숨기기용 표식: 주인 지문(oh)을 한 번 더 해시해서 12자리만 — 다른 사람에게 보여도 oh는 알 수 없어요
async function muteKey(oh) { const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode('amollang-mute|' + oh)); return [...new Uint8Array(buf)].slice(0, 6).map(b => b.toString(16).padStart(2, '0')).join(''); }
const HOF_CACHE_MS = 15000; // 명예의 전당 목록 기억 시간
const LEGEND_MS = 3 * 60 * 1000; // ★7을 잡으면 모두에게 축하 알림 + 무지개 이벤트 (3분)
const LEGEND_IDS = new Set(['rainbowwhale', 'auroraray', 'rainbowflyer', 'prismjelly', 'rainbowseahorse', 'chaeunryong', 'chilbokoi', 'rainbowtrout', 'rainbowveil', 'rainbowsturgeon', 'rainbowlenok', 'tpmantis', 'tpmitten', 'tpsala', 'tpeel', 'tpkkeokji', 'tpturtle']);
const MAX_MSG = 8192;    // 메시지 최대 크기(바이트) — 큰 수조(최대 200마리) 구경 정보까지 들어가게
const MAX_RATE = 20;     // 접속자 1명당 초당 최대 메시지 수
const TRAP_KEEP_MS = 14 * 24 * 3600 * 1000; // 🪤 주인이 14일 동안 오지 않은 통발은 정리
const TRAP_MAX = 80;
const TRAP_AUTO_MS = 7 * 24 * 3600 * 1000; // 🪤 친 뒤 7일 동안 주인이 걷지 않으면 자동 회수(물에서 사라짐)      // 🪤 한 섬에 보여 줄 통발 수
const CHAT_KEEP = 100;   // 섬마다 보관하는 최근 채팅 수 (넘으면 오래된 것부터 삭제)
const CHAT_TTL = 2 * 3600e3;   // 채팅은 100개 안이라도 2시간이 지나면 지워요
const SYS_KEEP = 100;    // 📢 알림 줄(★7·희귀종·최장 기록)은 따로 최근 100개까지 보관해요
const SYS_TTL = 12 * 3600e3;   // 📢 알림 줄은 12시간이 지나면 지워요
const CHAT_U = "(sj IS NULL OR sj = '')", CHAT_S = "(sj IS NOT NULL AND sj != '')";
const CHAT_LEN = 60;     // 채팅 한 줄 최대 글자 수
const CHAT_GAP = 1000;   // 같은 사람이 채팅을 보낼 수 있는 최소 간격(ms) · 화면은 1.5초 간격이라 전송 지연이 있어도 버려지지 않아요

const EMOJI = new Set(["👋", "🙇", "🙏", "🤝", "✌️", "🫡", "🙌", "👀", "😊", "😆", "🥹", "😌", "😴", "🤔", "😮", "😭", "😤", "🥶", "🫠", "😎", "🤣", "😇", "🥳", "😑", "👍", "👏", "🔥", "💪", "🎉", "✨", "❤️", "💯", "🎣", "🐟", "🐠", "🐡", "🦑", "🦀", "🐙", "🦈", "🐳", "🌊", "⚓", "🪝", "☕", "🍜", "🍙", "🍎", "🍊", "🍑", "🌸", "🌳", "🏕️", "🔥", "🌙", "⭐", "🌧️", "🍀", "🦋", "🐚", "😋", "🤗", "🥺", "😅", "🐬"]); // 뒤 4개: 오래된 PC에서 네모로 보이던 🫡🥹🫠🪝 대신 쓰는 이모지 (예전 것도 계속 받아요)
const SPECIES_LIST = ["goby", "halfbeak", "jack", "mackerel", "rockfish", "greenling", "schlegeli", "porgy", "bass", "flounder", "starfish", "chub", "crucian", "loach", "carp", "catfish", "mandarin", "goldfish", "filefish", "puffer", "redbream", "oplegnathus", "hairtail", "mullet", "dodari", "stingray", "moray", "tuna", "sunfish", "octopus", "squid", "webfoot", "seahorse", "bluecrab", "snowcrab", "prawn", "spinylobster", "jellyfish", "urchin", "catshark", "blueshark", "hammerhead", "whaleshark", "clownfish", "bluetang", "emperorangel", "butterfly", "mandarinfish", "lionfish", "parrotfish", "boxfish", "medaka", "minnow", "kkeokji", "sweetfish", "masu", "snakehead", "eel", "crayfish", "freshshrimp", "turtle", "koi", "guppy", "betta", "arowana", "seal", "dolphin", "orca", "seaotter", "otter", "anchovy", "bekasquid", "hermitcrab", "seacucumber", "sandlance", "shorecrab", "bitterling", "topmouth", "gizzardshad", "yellowcroaker", "saury", "herring", "flatfish", "wrasse", "sillago", "damsel", "darkchub", "sandgudgeon", "monkfish", "scorpionfish", "spanishmack", "croaker", "cuttlefish", "conger", "gurnard", "yellowtang", "bagrid", "skygager", "amberjack", "yellowtail", "kobudai", "bigfinsquid", "hairycrab", "sevenband", "lobster", "moorishidol", "triggerfish", "leopardshark", "lenok", "stickleback", "giantgrouper", "marlin", "swordfish", "sailfish", "kingcrab", "giantoctopus", "dumbo", "vampiresquid", "opah", "tigershark", "greatwhite", "thresher", "footballfish", "napoleon", "chimaera", "giantmoray", "sturgeon", "giantcatfish", "mutae", "goldkoi", "humpback", "bluewhale", "spermwhale", "beluga", "narwhal", "sealion", "walrus", "dugong", "manatee", "leatherback", "greenturtle", "giantsquid", "oarfish", "coelacanth", "mantaray", "leafyseadragon", "goldmandarin", "eoreumchi", "arapaima", "mihojonggae", "rainbowwhale", "auroraray", "rainbowflyer", "prismjelly", "rainbowseahorse", "chaeunryong", "chilbokoi", "rainbowtrout", "rainbowveil", "rainbowsturgeon", "seal_r", "dolphin_r", "orca_r", "seaotter_r", "otter_r", "marlin_r", "humpback_r", "bluewhale_r", "spermwhale_r", "beluga_r", "narwhal_r", "sealion_r", "walrus_r", "dugong_r", "manatee_r", "leatherback_r", "greenturtle_r", "giantsquid_r", "oarfish_r", "coelacanth_r", "mantaray_r", "leafyseadragon_r", "goldmandarin_r", "eoreumchi_r", "arapaima_r", "mihojonggae_r", "taimen", "jachi", "salmon", "dolsangeo", "kumgangmochi", "dukjunggae", "tunggari", "chamgalgyeoni", "salamander", "gar", "hwangbok", "ungeo", "kkeokjeongi", "nuchi", "hwangeo", "chamge", "rainbowlenok", "taimen_r", "jachi_r", "gar_r", "carp_r", "tpmantis", "tpmitten", "tpsala", "tpeel", "tpkkeokji", "tpturtle", "giantoctopus_r", "kingcrab_r", "mutae_r", "bagrid_r", "dukjunggae_r", "crayfish_r", "tunggari_r", "crucian_r", "freshshrimp_r"];
// 생물별 최대 크기(cm): 명예의 전당 기록 검증용
const SPECIES_MAX = {"goby": 24.0, "halfbeak": 35.0, "jack": 30.0, "mackerel": 38.0, "rockfish": 28.0, "greenling": 35.0, "schlegeli": 45.0, "porgy": 55.0, "bass": 80.0, "flounder": 80.0, "starfish": 20.0, "chub": 16.0, "crucian": 32.0, "loach": 18.0, "carp": 80.0, "catfish": 70.0, "mandarin": 45.0, "goldfish": 16.0, "filefish": 30.0, "puffer": 40.0, "redbream": 80.0, "oplegnathus": 60.0, "hairtail": 150.0, "mullet": 60.0, "dodari": 35.0, "stingray": 120.0, "moray": 120.0, "tuna": 250.0, "sunfish": 300.0, "octopus": 90.0, "squid": 45.0, "webfoot": 20.0, "seahorse": 18.0, "bluecrab": 25.0, "snowcrab": 40.0, "prawn": 25.0, "spinylobster": 40.0, "jellyfish": 35.0, "urchin": 12.0, "catshark": 60.0, "blueshark": 300.0, "hammerhead": 400.0, "whaleshark": 900.0, "clownfish": 11.0, "bluetang": 30.0, "emperorangel": 40.0, "butterfly": 20.0, "mandarinfish": 8.0, "lionfish": 35.0, "parrotfish": 60.0, "boxfish": 20.0, "medaka": 4.0, "minnow": 15.0, "kkeokji": 20.0, "sweetfish": 28.0, "masu": 40.0, "snakehead": 90.0, "eel": 90.0, "crayfish": 12.0, "freshshrimp": 4.0, "turtle": 30.0, "koi": 80.0, "guppy": 6.0, "betta": 7.0, "arowana": 100.0, "seal": 200.0, "dolphin": 260.0, "orca": 300.0, "seaotter": 145.0, "otter": 120.0, "anchovy": 14.0, "bekasquid": 15.0, "hermitcrab": 8.0, "seacucumber": 30.0, "sandlance": 18.0, "shorecrab": 6.0, "bitterling": 9.0, "topmouth": 12.0, "gizzardshad": 30.0, "yellowcroaker": 30.0, "saury": 35.0, "herring": 35.0, "flatfish": 35.0, "wrasse": 25.0, "sillago": 30.0, "damsel": 12.0, "darkchub": 20.0, "sandgudgeon": 25.0, "monkfish": 100.0, "scorpionfish": 30.0, "spanishmack": 100.0, "croaker": 90.0, "cuttlefish": 35.0, "conger": 100.0, "gurnard": 40.0, "yellowtang": 20.0, "bagrid": 30.0, "skygager": 80.0, "amberjack": 130.0, "yellowtail": 100.0, "kobudai": 90.0, "bigfinsquid": 50.0, "hairycrab": 15.0, "sevenband": 80.0, "lobster": 50.0, "moorishidol": 25.0, "triggerfish": 30.0, "leopardshark": 180.0, "lenok": 70.0, "stickleback": 8.0, "giantgrouper": 250.0, "marlin": 400.0, "swordfish": 350.0, "sailfish": 300.0, "kingcrab": 80.0, "giantoctopus": 300.0, "dumbo": 30.0, "vampiresquid": 30.0, "opah": 180.0, "tigershark": 450.0, "greatwhite": 550.0, "thresher": 450.0, "footballfish": 60.0, "napoleon": 200.0, "chimaera": 120.0, "giantmoray": 300.0, "sturgeon": 250.0, "giantcatfish": 250.0, "mutae": 200.0, "goldkoi": 90.0, "humpback": 700.0, "bluewhale": 950.0, "spermwhale": 600.0, "beluga": 450.0, "narwhal": 500.0, "sealion": 250.0, "walrus": 350.0, "dugong": 320.0, "manatee": 380.0, "leatherback": 200.0, "greenturtle": 130.0, "giantsquid": 950.0, "oarfish": 800.0, "coelacanth": 200.0, "mantaray": 600.0, "leafyseadragon": 35.0, "goldmandarin": 50.0, "eoreumchi": 45.0, "arapaima": 300.0, "mihojonggae": 10.0, "rainbowwhale": 950.0, "auroraray": 450.0, "rainbowflyer": 60.0, "prismjelly": 90.0, "rainbowseahorse": 35.0, "chaeunryong": 900.0, "chilbokoi": 120.0, "rainbowtrout": 110.0, "rainbowveil": 50.0, "rainbowsturgeon": 280.0, "seal_r": 200.0, "dolphin_r": 260.0, "orca_r": 300.0, "seaotter_r": 145.0, "otter_r": 120.0, "marlin_r": 400.0, "humpback_r": 700.0, "bluewhale_r": 950.0, "spermwhale_r": 600.0, "beluga_r": 450.0, "narwhal_r": 500.0, "sealion_r": 250.0, "walrus_r": 350.0, "dugong_r": 320.0, "manatee_r": 380.0, "leatherback_r": 200.0, "greenturtle_r": 130.0, "giantsquid_r": 950.0, "oarfish_r": 800.0, "coelacanth_r": 200.0, "mantaray_r": 600.0, "leafyseadragon_r": 35.0, "goldmandarin_r": 50.0, "eoreumchi_r": 45.0, "arapaima_r": 300.0, "mihojonggae_r": 10.0, "taimen": 200.0, "jachi": 100.0, "salmon": 85.0, "dolsangeo": 15.0, "kumgangmochi": 10.0, "dukjunggae": 15.0, "tunggari": 12.0, "chamgalgyeoni": 15.0, "salamander": 18.0, "gar": 200.0, "hwangbok": 45.0, "ungeo": 30.0, "kkeokjeongi": 17.0, "nuchi": 60.0, "hwangeo": 45.0, "chamge": 9.0, "rainbowlenok": 140.0, "taimen_r": 200.0, "jachi_r": 100.0, "gar_r": 200.0, "carp_r": 150.0, "tpmantis": 45.0, "tpmitten": 30.0, "tpsala": 40.0, "tpeel": 120.0, "tpkkeokji": 45.0, "tpturtle": 80.0, "giantoctopus_r": 300.0, "kingcrab_r": 80.0, "mutae_r": 200.0, "bagrid_r": 30.0, "dukjunggae_r": 15.0, "crayfish_r": 12.0, "tunggari_r": 12.0, "crucian_r": 32.0, "freshshrimp_r": 4.0};
const SPECIES = new Set(SPECIES_LIST);
// 희귀종(★6 색깔 다른 친구들): 잡으면 모든 섬에 알림만 (무지개 이벤트 없음)
const RARE_IDS = new Set(SPECIES_LIST.filter(x => x.endsWith('_r')));
// ★6 (신화) 생물: 명예의 전당 최장 기록을 세우면 모든 섬 채팅창에 알려요
const MYTH_IDS = new Set(['seal', 'dolphin', 'orca', 'seaotter', 'otter', 'marlin', 'humpback', 'bluewhale', 'spermwhale', 'beluga', 'narwhal', 'sealion', 'walrus', 'dugong', 'manatee', 'leatherback', 'greenturtle', 'giantsquid', 'oarfish', 'coelacanth', 'mantaray', 'leafyseadragon', 'goldmandarin', 'eoreumchi', 'arapaima', 'mihojonggae']);
// 채팅창 알림 줄(★7·희귀종·최장 기록): 섬 채팅 기록에 같이 남겨서 새로 들어온 사람도 볼 수 있어요
function sysNote(o) {
  if (!o || typeof o !== 'object') return null;
  const k = ['lg', 'rr', 'rec'].includes(o.k) ? o.k : null; const id = String(o.id || '');
  if (!k || !SPECIES_MAX[id]) return null;
  const s = Math.round(Number(o.s) * 10) / 10; const ts = Number(o.ts);
  if (!Number.isFinite(s) || s <= 0 || !Number.isFinite(ts) || ts <= 0) return null;
  return { k, id, s, n: String(o.n || '익명의 낚시꾼').slice(0, 20), ts: Math.floor(ts), rec: o.rec ? 1 : 0 };
}
const N_ADJ = 60, N_NOUN = 60;
// 화면과 같은 랜덤 이름 낱말 (예전 이름을 찾을 때 써요)
const NAME_ADJ = ['졸린','느긋한','수줍은','배고픈','행복한','조용한','용감한','꼼꼼한','엉뚱한','다정한','새벽의','반짝이는','동글동글한','씩씩한','몽글몽글한','하품하는','기다리는','낭만적인','차분한','깜찍한','부지런한','느릿느릿한','휘파람부는','멍때리는','설레는','포근한','잔잔한','노을빛','별빛','따끈한','말랑한','성실한','수상한','신난','꿈꾸는','해맑은','소심한','당당한','폭신한','산책하는','수다스러운','꾸벅꾸벅','쫀득한','보송보송한','두근대는','헤엄치는','나른한','춤추는','뒹구는','기지개켜는','반가운','귀여운','든든한','상냥한','명랑한','촉촉한','햇살같은','달빛','파도타는','물장구치는'];
const NAME_NOUN = ['망둥어','갈매기','고등어','볼락','우럭','광어','문어','해파리','소라게','조개','꽃게','전갱이','붕어','잉어','메기','낚시꾼','선장','등대지기','파도','물결','돌고래','해달','펭귄','수달','불가사리','오징어','새우','미역','거북이','물개','복어','고래','해마','다람쥐','너구리','토끼','고양이','강아지','부엉이','반딧불이','가오리','참치','연어','꽁치','멸치','전복','성게','산호','해초','물범','바다사자','가마우지','펠리컨','뱃사공','어부','모래성','조약돌','야자수','정어리','흰동가리'];
function nameStr(nm) {
  if (!nm || typeof nm !== 'object') return '';
  if (typeof nm.nk === 'string' && nm.nk.trim()) return cleanNick(nm.nk) || '';
  if (!Number.isInteger(nm.a) || !Number.isInteger(nm.b)) return '';
  return cleanNick(NAME_ADJ[Math.abs(nm.a) % NAME_ADJ.length] + ' ' + NAME_NOUN[Math.abs(nm.b) % NAME_NOUN.length]) || '';
}
// 🐚 용궁 소라 룰렛: 30초마다 (20초 베팅 · 7초 회전 · 3초 결과). 결과는 베팅 마감 뒤에 섬 서버가 정해요
const RW_ROUND = 30000, RW_BET = 20000, RW_GRACE = 1500;
const RW_N = 26;                 // 🐟12 · 🦀6 · 🐙4 · 🐬2 · 🐋1 · 🦑1 (칸 배치는 화면과 같아요)
const RW_CAP = [5000, 5000, 5000, 5000, 5000], RW_MAX = 5000;  // 한 판 합계 5,000 · 한 칸에 전부 걸어도 돼요
const STATES = new Set(['idle', 'cast', 'wait', 'bite', 'fight']);

const num = (v, a, b, d) => { v = +v; return Number.isFinite(v) ? Math.min(b, Math.max(a, v)) : d; };
const r2 = v => Math.round(v * 100) / 100;
const idx = (v, mod) => Math.abs(v | 0) % mod;
const arr = (x, k) => (Array.isArray(x) && x.length === k ? x : null);

// ---------- 채팅 필터 (욕설·연락처·링크 가리기) ----------
const BAD = ['씨발', '시발', '씨빨', '시빨', 'ㅅㅂ', 'ㅆㅂ', '병신', '븅신', 'ㅂㅅ', '개새끼', '개새', '새끼', '좆', '존나', '졸라', 'ㅈㄴ', '지랄', 'ㅈㄹ', '미친놈', '미친년', '닥쳐', '꺼져', '애미', '에미', '느금', '니미', '엠창', '섹스', '야동', '자살', 'fuck', 'shit', 'bitch', 'sex', 'porn'];
function maskText(s) {
  // 링크·도메인
  s = s.replace(/(https?:\/\/|www\.)\S*/gi, '(링크)').replace(/\b[\w-]+\.(com|net|org|kr|co|io|me|gg|xyz|ly|link|site|shop)\b\S*/gi, '(링크)');
  // 전화번호·긴 숫자
  s = s.replace(/\d[\d .-]{7,}\d/g, '(숫자)');
  // 욕설 (띄어쓰기·기호를 끼워 넣은 경우도 잡는다)
  for (const w of BAD) {
    const re = new RegExp(Array.from(w).map(ch => ch.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('[\\s._\\-~*!0-9]*'), 'gi');
    if (re.test(s)) s = s.replace(re, m => '♡'.repeat(Math.min(4, Array.from(m).length)));
  }
  return s;
}
function cleanChat(s) {
  s = String(s ?? '').replace(/[\u0000-\u001f\u007f\u200b-\u200f\u202a-\u202e\u2060-\u2064]/g, '').replace(/\s+/g, ' ').trim();
  s = Array.from(s).slice(0, CHAT_LEN).join('');
  return s ? maskText(s) : '';
}
const BOARD_LEN = 200, BOARD_KEEP = 300;
function cleanBoard(s) {
  s = String(s ?? '').replace(/\r/g, '').replace(/[\u0000-\u0009\u000b-\u001f\u007f\u200b-\u200f\u202a-\u202e\u2060-\u2064]/g, '')
    .replace(/[ \t]+/g, ' ').replace(/\n{3,}/g, '\n\n').trim();
  s = Array.from(s).slice(0, BOARD_LEN).join('');
  return s ? maskText(s) : '';
}

// 직접 정한 닉네임 검사 (2~10자, 한글·영문·숫자·띄어쓰기·_, 금지어 없음). 통과 못 하면 '' → 랜덤 이름으로 보인다
const NICK_BAN = ['용왕', '운영자', '관리자', '운영진', '영자', 'admin', 'gm', 'system', '시스템', 'claude'];
// 관리자 페이지에서 '운영자 계정'으로 등록한 계정만 이 낱말들을 닉네임에 쓸 수 있어요
// '영자'는 게시판 댓글의 운영자 표시(🛡 영자)라서 운영자 계정만 써요
const OP_WORDS = ['운영자', '관리자', '운영진', '영자', 'admin', 'gm'];
const hasOpWord = v => { const low = String(v || '').toLowerCase().replace(/[\s_]/g, ''); return OP_WORDS.some(w => low.includes(w)); };
function cleanNickOp(v) {
  if (typeof v !== 'string') return '';
  const s = v.replace(/[\u0000-\u001f\u007f\u200b-\u200f\u202a-\u202e\u2060-\u2064]/g, '').replace(/\s+/g, ' ').trim();
  const len = Array.from(s).length;
  if (len < 2 || len > 10 || !/^[가-힣a-zA-Z0-9 _]+$/.test(s)) return '';
  const low = s.toLowerCase().replace(/[\s_]/g, '');
  if (NICK_BAN.some(w => !OP_WORDS.includes(w) && low.includes(w))) return '';
  if (cleanChat(s) !== s) return '';
  return s;
}
// 운영자 출입증: 계정 서버가 서명하고(ADMIN_KEY로), 섬 서버가 확인해요
async function opSign(env, u, e) {
  if (!env.ADMIN_KEY) return '';
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode('amollang-op|' + String(env.ADMIN_KEY)), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const sig = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode('op|' + u + '|' + e));
  return [...new Uint8Array(sig)].map(b => b.toString(16).padStart(2, '0')).join('');
}
async function opVerify(env, t) {
  if (!t || typeof t !== 'object' || typeof t.u !== 'string' || typeof t.s !== 'string' || !Number.isFinite(+t.e) || +t.e < Date.now()) return false;
  const want = await opSign(env, t.u, +t.e);
  return !!want && want.length === t.s.length && sameStr(want, t.s);
}
function cleanNick(v) {
  if (typeof v !== 'string') return '';
  const s = v.replace(/[\u0000-\u001f\u007f\u200b-\u200f\u202a-\u202e\u2060-\u2064]/g, '').replace(/\s+/g, ' ').trim();
  const len = Array.from(s).length;
  if (len < 2 || len > 10 || !/^[가-힣a-zA-Z0-9 _]+$/.test(s)) return '';
  const low = s.toLowerCase().replace(/[\s_]/g, '');
  if (NICK_BAN.some(w => low.includes(w))) return '';
  if (cleanChat(s) !== s) return '';
  return s;
}

// 받은 상태값을 알려진 필드·범위로만 다시 만든다 (악성 입력 차단)
function sanitize(d, op) {
  if (!d || typeof d !== 'object') return null;
  const p = arr(d.p, 4); if (!p) return null;
  const n = arr(d.n, 2) || [0, 0], lk = arr(d.lk, 6) || arr(d.lk, 4) || [0, 0, 0, 0], f = arr(d.f, 2) || [0, 0];
  const ck = arr(d.ck, 5);
  return {
    v: 3,
    n: [idx(n[0], N_ADJ), idx(n[1], N_NOUN)],
    nk: op ? cleanNickOp(d.nk) : cleanNick(d.nk),
    op: op ? 1 : 0,
    lk: [idx(lk[0], 8), idx(lk[1], 12), idx(lk[2], 5), idx(lk[3], 12), idx(lk[4], 13), idx(lk[5], 13)],   // 모자 · 모자 색 · 상의 · 상의 색 · 하의 색 · 신발 색 (하의·신발 0번 = 기본색)
    p: [r2(num(p[0], -220, 220, 0)), r2(num(p[1], -220, 220, 0)), r2(num(p[2], -50, 50, 0)), r2(num(p[3], 0, 3, 0))],
    m: d.m === 1 ? 1 : 0,
    st: STATES.has(d.st) ? d.st : 'idle',
    f: [r2(num(f[0], -280, 280, 0)), r2(num(f[1], -280, 280, 0))],
    fd: r2(num(d.fd, 0, 1, 1)), ft: r2(num(d.ft, 0, 1, 0)), cd: r2(num(d.cd, 1, 40, 10)),
    eid: idx(d.eid, 1e9), e: EMOJI.has(d.e) ? d.e : '',
    cid: idx(d.cid, 1e9), cs: SPECIES.has(d.cs) ? d.cs : '', cz: r2(num(d.cz, 0, 1000, 0)),
    j: num(d.j, 0, 1e13, 0),
    ai: idx(d.ai, 32), ak: d.ak === 1 ? 1 : 0, an: idx(d.an, 1e9),
    lv: Array.isArray(d.lv) ? d.lv.slice(0, 5).filter(e => Array.isArray(e) && e.length === 2).map(e => [idx(e[0], 32), Math.floor(num(e[1], 0, 1e6, 0))]) : [],
    rd: num(d.rd | 0, 1, 7, 1),
    pk: idx(d.pk, 4),
    pt: d.pt === 1 ? 1 : 0,
    fl: idx(d.fl, 4),
    bx: idx(d.bx, 4),
    rl: idx(d.rl, 3),
    bt: d.bt === 1 ? 1 : 0,
    zs: idx(d.zs, 16),
    sd: typeof d.sd === 'string' && /^[a-z0-9]{6,16}$/.test(d.sd) ? d.sd : '',
    ck: ck ? [idx(ck[0], 3), idx(ck[1], 40), r2(num(ck[2], -220, 220, 0)), r2(num(ck[3], -220, 220, 0)), r2(num(ck[4], -50, 50, 0))] : [0, 0, 0, 0, 0],
  };
}
// 수조 자랑용 프로필
function sanitizeProfile(d) {
  if (!d || typeof d !== 'object') return null;
  const k = Array.isArray(d.k) ? d.k.slice(0, 200) : [];
  return {
    r: num(d.r | 0, 1, 7, 1),
    l: idx(d.l, 3),
    k: k.filter(x => Array.isArray(x) && x.length === 2).map(x => [idx(x[0], SPECIES_LIST.length), r2(num(x[1], 0.5, 1000, 10))]),
    m: num(d.m | 0, 0, 1e9, 0),
    b: num(d.b | 0, 0, 200, 0),
    c: num(d.c | 0, 50, 200, 50),
  };
}

export class Island extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    // 'ping' → 'pong' 자동 응답: 객체를 깨우지 않아 비용이 들지 않는다
    this.ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair('ping', 'pong'));
    this.sql = ctx.storage.sql;
    this.sql.exec('CREATE TABLE IF NOT EXISTS chat2(id INTEGER PRIMARY KEY AUTOINCREMENT, ts INTEGER, a INTEGER, b INTEGER, nk TEXT, m TEXT)');
    this.sql.exec('DROP TABLE IF EXISTS chat'); // 예전 형식 채팅 표는 정리
    // 채팅 줄 주인 지문(oh): 이름을 바꾸면 지난 채팅 기록 이름도 함께 바꿔요 (밖으로는 보내지 않아요)
    if (!new Set(this.sql.exec('PRAGMA table_info(chat2)').toArray().map(r => r.name)).has('oh')) this.sql.exec('ALTER TABLE chat2 ADD COLUMN oh TEXT');
    if (!new Set(this.sql.exec('PRAGMA table_info(chat2)').toArray().map(r => r.name)).has('sj')) this.sql.exec('ALTER TABLE chat2 ADD COLUMN sj TEXT');
    // 채팅 숨기기용 표식(mk): 주인 지문(oh)에서 한 방향으로만 만든 값 — 다시 접속해도 같아서 '이 사람 채팅 숨기기'가 유지돼요
    if (!new Set(this.sql.exec('PRAGMA table_info(chat2)').toArray().map(r => r.name)).has('mk')) this.sql.exec('ALTER TABLE chat2 ADD COLUMN mk TEXT');
    this.sql.exec('CREATE TABLE IF NOT EXISTS rw(r INTEGER PRIMARY KEY, s INTEGER, ts INTEGER)');
    // 🪤 통발: 누가(이름) 어디에(위치) 어떤 통발을 쳤는지만 보관해요 · 안에 든 물고기는 서버에 없어요(주인 화면에서만 계산)
    // oh(주인 지문)는 밖으로 보내지 않고, 대신 무작위 표시 번호(k)를 보내요
    this.sql.exec('CREATE TABLE IF NOT EXISTS traps(oh TEXT PRIMARY KEY, k TEXT, lv INTEGER, x REAL, z REAL, a INTEGER, b INTEGER, nk TEXT, op INTEGER, ts INTEGER)');
    // 미끼 표시(bt): 1=🍯 꿀떡 주머니 · 2=💎 진주 이슬 (부표 효과만 보여 주고, 안에 든 물고기는 여전히 비밀)
    if (!new Set(this.sql.exec('PRAGMA table_info(traps)').toArray().map(r => r.name)).has('bt')) this.sql.exec('ALTER TABLE traps ADD COLUMN bt INTEGER DEFAULT 0');
    if (!new Set(this.sql.exec('PRAGMA table_info(traps)').toArray().map(r => r.name)).has('pt')) this.sql.exec('ALTER TABLE traps ADD COLUMN pt INTEGER DEFAULT 0');
    // 깃발 색(fc): 주인 캐릭터의 모자 색 (#rrggbb · 모자가 없으면 빈 값 → 통발 기본 깃발 색)
    if (!new Set(this.sql.exec('PRAGMA table_info(traps)').toArray().map(r => r.name)).has('fc')) this.sql.exec("ALTER TABLE traps ADD COLUMN fc TEXT DEFAULT ''");
  }
  // 통발 목록: 14일 넘게 주인이 다시 오지 않은 통발은 정리해요
  // 🪤 친 지 7일 지난 통발(친 시각을 모르는 예전 통발은 주인이 마지막으로 보낸 시각 기준)과 14일 동안 주인이 안 온 통발을 정리하고, 섬에 있는 사람들에게 알려요
  trapExpire(bc) {
    const now = Date.now();
    const old = this.sql.exec('SELECT k FROM traps WHERE ts < ? OR (CASE WHEN pt > 0 THEN pt ELSE ts END) < ?', now - TRAP_KEEP_MS, now - TRAP_AUTO_MS).toArray();
    if (!old.length) return;
    this.sql.exec('DELETE FROM traps WHERE ts < ? OR (CASE WHEN pt > 0 THEN pt ELSE ts END) < ?', now - TRAP_KEEP_MS, now - TRAP_AUTO_MS);
    if (bc) for (const r of old) this.broadcast({ t: 'tpx', k: r.k }, null);
  }
  trapList() {
    this.trapExpire(true);
    return this.sql.exec('SELECT k, lv, x, z, a, b, nk, op, bt, fc FROM traps ORDER BY ts DESC LIMIT ?', TRAP_MAX).toArray()
      .map(r => ({ k: r.k, lv: r.lv, x: r.x, z: r.z, n: [r.a, r.b], nk: r.nk || '', op: r.op ? 1 : 0, b: (r.bt | 0) & 3, fc: r.fc || '' }));
  }
  // 채팅 정리: 일반 채팅은 최근 CHAT_KEEP개 + CHAT_TTL(2시간) 안의 것만 · 알림 줄은 최근 SYS_KEEP개 + SYS_TTL(12시간) 안의 것만
  chatPrune() {
    const now = Date.now();
    this.sql.exec(`DELETE FROM chat2 WHERE ${CHAT_U} AND (ts < ? OR id NOT IN (SELECT id FROM chat2 WHERE ${CHAT_U} ORDER BY id DESC LIMIT ?))`, now - CHAT_TTL, CHAT_KEEP);
    this.sql.exec(`DELETE FROM chat2 WHERE ${CHAT_S} AND (ts < ? OR id NOT IN (SELECT id FROM chat2 WHERE ${CHAT_S} ORDER BY id DESC LIMIT ?))`, now - SYS_TTL, SYS_KEEP);
  }
  // 알림 줄을 채팅 기록에 넣어요 (12시간이 지나면 지우고, 알림 줄끼리 최근 SYS_KEEP개까지)
  addSys(o) {
    const sj = JSON.stringify(o);
    if (this.sql.exec('SELECT id FROM chat2 WHERE sj = ?', sj).toArray()[0]) return false;
    this.sql.exec('INSERT INTO chat2(ts, a, b, nk, m, oh, sj) VALUES (?, 0, 0, ?, ?, NULL, ?)', o.ts, '', '', sj);
    this.chatPrune();
    return true;
  }

  // 룰렛 결과: 있으면 그대로, 없으면(마감 뒤에만) 새로 뽑아 저장 · 최근 600판(약 5시간)만 보관
  rwRes(r, make) {
    const row = this.sql.exec('SELECT s FROM rw WHERE r = ?', r).toArray()[0];
    if (row) return row.s;
    if (!make) return null;
    const u = new Uint32Array(1); let s;
    do { crypto.getRandomValues(u); } while (u[0] >= Math.floor(0x100000000 / RW_N) * RW_N);
    s = u[0] % RW_N;
    this.sql.exec('INSERT OR IGNORE INTO rw(r, s, ts) VALUES (?, ?, ?)', r, s, Date.now());
    this.sql.exec('DELETE FROM rw WHERE r < ?', r - 600);
    return this.sql.exec('SELECT s FROM rw WHERE r = ?', r).toArray()[0].s;
  }
  rwState(live) {
    const now = Date.now(), r = Math.floor(now / RW_ROUND), bets = [];
    for (const w of live) { const a = w.deserializeAttachment(); if (a && a.rb && a.rb.r === r && a.p) bets.push({ id: a.id, n: a.p.n, nk: a.p.nk || '', op: a.p.op ? 1 : 0, b: a.rb.b }); }
    const last = this.sql.exec('SELECT r, s FROM rw ORDER BY r DESC LIMIT 12').toArray().map(x => [x.r, x.s]);
    return { now, r, bets, last };
  }

  recentChat() {
    this.chatPrune();
    const u = this.sql.exec(`SELECT id, ts, a, b, nk, m, sj, mk FROM chat2 WHERE ${CHAT_U} AND ts >= ? ORDER BY id DESC LIMIT ?`, Date.now() - CHAT_TTL, CHAT_KEEP).toArray();
    const y = this.sql.exec(`SELECT id, ts, a, b, nk, m, sj, mk FROM chat2 WHERE ${CHAT_S} AND ts >= ? ORDER BY id DESC LIMIT ?`, Date.now() - SYS_TTL, SYS_KEEP).toArray();
    return u.concat(y).sort((p, q) => p.id - q.id)
      .map(r => { if (r.sj) { let o = null; try { o = sysNote(JSON.parse(r.sj)); } catch {} return o ? { ts: r.ts, sy: o } : null; } return { ts: r.ts, n: [r.a, r.b], nk: r.nk || '', op: hasOpWord(r.nk) ? 1 : 0, m: r.m, mk: r.mk || undefined }; })
      .filter(Boolean);
  }

  async fetch(request) {
    if (request.headers.get('Upgrade') !== 'websocket') {
      // 계정 저장소(Worker)에서만 보내는 내부 알림: ★7 축하
      if (request.method === 'POST' && new URL(request.url).pathname === '/legend') {
        let lg = null; try { lg = await request.json(); } catch {}
        if (lg && LEGEND_IDS.has(lg.id) && lg.until > Date.now()) {
          await this.ctx.storage.put('legend', lg);
          const o = sysNote({ k: 'lg', id: lg.id, s: lg.s, n: lg.n, ts: lg.ts, rec: lg.rec });
          if (o) this.addSys(o);
          this.broadcast({ t: 'lg', n: lg.n, id: lg.id, s: lg.s, left: lg.until - Date.now(), ts: lg.ts || 0, rec: lg.rec ? 1 : 0 }, null);
        }
        return new Response('ok');
      }
      if (request.method === 'POST' && new URL(request.url).pathname === '/rare') {
        let o = null; try { o = await request.json(); } catch {}
        if (o && RARE_IDS.has(o.id)) {
          const so = sysNote({ k: 'rr', id: o.id, s: o.s, n: o.n, ts: o.ts, rec: o.rec });
          if (so) this.addSys(so);
          this.broadcast({ t: 'rr', n: String(o.n || '').slice(0, 20), id: o.id, s: o.s, ts: o.ts, rec: o.rec ? 1 : 0 }, null);
        }
        return new Response('ok');
      }
      if (request.method === 'POST' && new URL(request.url).pathname === '/note') {
        let o = null; try { o = sysNote(await request.json()); } catch {}
        if (o && o.k === 'rec') { this.addSys(o); this.broadcast({ t: 'note', o }, null); }
        return new Response('ok');
      }
      return new Response('Expected WebSocket', { status: 426 });
    }
    const lgNow = await this.ctx.storage.get('legend');
    this.lastPrune = 0; this.prune();
    const live = this.ctx.getWebSockets().filter(w => { const a = w.deserializeAttachment(); return a && !a.full && !a.gone; });
    const { 0: client, 1: server } = new WebSocketPair();
    if (live.length >= CAP) {
      this.ctx.acceptWebSocket(server);
      server.serializeAttachment({ full: true });
      server.send(JSON.stringify({ t: 'full' }));
      server.close(4001, 'full');
      return new Response(null, { status: 101, webSocket: client });
    }
    this.ctx.acceptWebSocket(server);
    const id = crypto.randomUUID().replace(/-/g, '').slice(0, 10);
    server.serializeAttachment({ id, p: null, sec: 0, cnt: 0, lc: 0, t0: Date.now() });
    const peers = [];
    for (const w of live) { const a = w.deserializeAttachment(); if (a && a.p) peers.push({ id: a.id, p: a.p, mk: a.mk || undefined }); }
    const lgLeft = lgNow && lgNow.until > Date.now() ? lgNow.until - Date.now() : 0;
    server.send(JSON.stringify({ t: 'welcome', id, peers, cap: CAP, chat: this.recentChat(), lg: lgLeft ? { n: lgNow.n, id: lgNow.id, s: lgNow.s, left: lgLeft, ts: lgNow.ts || 0, rec: lgNow.rec ? 1 : 0 } : null, rw: this.rwState(live), tp: this.trapList(), lgp: lgNow && lgNow.until > Date.now() - 2 * 3600000 ? { a: lgNow.until - LEGEND_MS - Date.now(), b: lgNow.until - Date.now() } : null }));
    return new Response(null, { status: 101, webSocket: client });
  }

  webSocketMessage(ws, msg) {
    if (typeof msg !== 'string' || msg.length > MAX_MSG) return;
    const a = ws.deserializeAttachment();
    if (!a || a.full) return;
    const sec = Math.floor(Date.now() / 1000);
    if (a.sec !== sec) { a.sec = sec; a.cnt = 0; }
    if (++a.cnt > MAX_RATE) { ws.serializeAttachment(a); if (msg.startsWith('{"t":"c"')) { try { ws.send('{"t":"cx","r":"rate"}'); } catch {} } return; }
    let m; try { m = JSON.parse(msg); } catch { ws.serializeAttachment(a); return; }
    if (!m || typeof m !== 'object') { ws.serializeAttachment(a); return; }
    if (m.t === 'p') {
      const p = sanitize(m.d, !!a.op);
      if (p) {
        // 같은 화면(sd)이 다시 연결됐다면, 남아 있던 예전 연결(유령)을 정리
        if (p.sd && a.sd !== p.sd) {
          a.sd = p.sd;
          for (const w of this.ctx.getWebSockets()) {
            if (w === ws) continue;
            const b = w.deserializeAttachment();
            if (b && !b.full && !b.gone && b.p && b.p.sd === p.sd) { this.leave(w); try { w.close(4002, 'replaced'); } catch {} }
          }
        }
        const op = a.p;
        a.p = p; a.la = Date.now(); ws.serializeAttachment(a); this.broadcast({ t: 'p', id: a.id, p }, ws);
        // 이름이 바뀌면 이 사람의 지난 채팅 기록 이름도 새 이름으로
        if (op && a.oh && (op.n[0] !== p.n[0] || op.n[1] !== p.n[1] || (op.nk || '') !== (p.nk || ''))) {
          const ts = this.sql.exec('SELECT ts FROM chat2 WHERE oh = ?', a.oh).toArray().map(r => r.ts);
          if (ts.length) { this.sql.exec('UPDATE chat2 SET a = ?, b = ?, nk = ? WHERE oh = ?', p.n[0], p.n[1], p.nk || '', a.oh); this.broadcast({ t: 'rn', ts, n: p.n, nk: p.nk || '', op: p.op ? 1 : 0 }, null); }
          // 통발 이름표도 새 이름으로
          const tr = this.sql.exec('SELECT k FROM traps WHERE oh = ?', a.oh).toArray()[0];
          if (tr) { this.sql.exec('UPDATE traps SET a = ?, b = ?, nk = ?, op = ? WHERE oh = ?', p.n[0], p.n[1], p.nk || '', p.op ? 1 : 0, a.oh); this.broadcast({ t: 'tpn', k: tr.k, n: p.n, nk: p.nk || '', op: p.op ? 1 : 0 }, null); }
        }
        this.prune(); return;
      }
    } else if (m.t === 'c') {
      const now = Date.now();
      const text = cleanChat(m.m);
      if (text && a.p && now - (a.lc || 0) >= CHAT_GAP) {
        a.lc = now; ws.serializeAttachment(a);
        const n = a.p.n, nk = a.p.nk || '';
        this.sql.exec('INSERT INTO chat2(ts, a, b, nk, m, oh, mk) VALUES (?, ?, ?, ?, ?, ?, ?)', now, n[0], n[1], nk, text, a.oh || null, a.mk || null);
        this.chatPrune();
        this.broadcast({ t: 'c', id: a.id, n, nk, op: a.p.op ? 1 : 0, m: text, ts: now, mk: a.mk || undefined }, null);
        return;
      }
      // 못 받은 채팅은 보낸 사람에게 알려서 다시 보내게 해요 (예전엔 말없이 버려져 채팅이 사라진 것처럼 보였어요)
      try { ws.send(JSON.stringify({ t: 'cx', r: !text ? 'bad' : !a.p ? 'np' : 'gap' })); } catch {}
      ws.serializeAttachment(a); return;
    } else if (m.t === 'opt') {
      // 운영자 출입증 확인 → 이 연결은 운영자 닉네임을 쓸 수 있어요
      opVerify(this.env, m.k).then(ok => { const b = ws.deserializeAttachment(); if (!b) return; b.op = ok ? 1 : 0; ws.serializeAttachment(b); try { ws.send(JSON.stringify({ t: 'opok', ok: !!ok })); } catch {} }).catch(() => {});
      ws.serializeAttachment(a);
      return;
    } else if (m.t === 'oh') {
      if (typeof m.h === 'string' && /^[0-9a-f]{16}$/.test(m.h)) {
        a.oh = m.h; ws.serializeAttachment(a);
        const h = m.h;
        muteKey(h).then(mk => { const b = ws.deserializeAttachment(); if (!b || b.oh !== h || b.mk === mk) return; b.mk = mk; ws.serializeAttachment(b); this.broadcast({ t: 'mk', id: b.id, mk }, ws); }).catch(() => {});
      }
      return;
    } else if (m.t === 'tp') {
      // 🪤 통발 치기(lv 2~6 · 위치) / 걷기(lv 0) · 주인 지문(h)이 있어야 해요
      if (typeof m.h === 'string' && /^[0-9a-f]{16}$/.test(m.h)) a.oh = m.h;
      const now = Date.now();
      if (!a.oh || now - (a.tpT || 0) < 1200) { ws.serializeAttachment(a); return; }
      a.tpT = now;
      const lv = m.lv | 0, x = +m.x, z = +m.z;
      // 예전 지문(로그인 전 손님 기록 등)으로 남아 있던 내 통발은 지워요
      if (Array.isArray(m.o)) for (const h of m.o.slice(0, 3)) { if (typeof h !== 'string' || !/^[0-9a-f]{16}$/.test(h) || h === a.oh) continue; const old = this.sql.exec('SELECT k FROM traps WHERE oh = ?', h).toArray()[0]; if (old) { this.sql.exec('DELETE FROM traps WHERE oh = ?', h); this.broadcast({ t: 'tpx', k: old.k }, null); } }
      const row = this.sql.exec('SELECT k, pt FROM traps WHERE oh = ?', a.oh).toArray()[0];
      if (lv === 0) {
        if (row) { this.sql.exec('DELETE FROM traps WHERE oh = ?', a.oh); this.broadcast({ t: 'tpx', k: row.k }, null); }
      } else if (lv >= 2 && lv <= 6 && Number.isFinite(x) && Number.isFinite(z) && Math.abs(x) < 400 && Math.abs(z) < 400) {
        const k = row ? row.k : crypto.randomUUID().replace(/-/g, '').slice(0, 10);
        const n = a.p && Array.isArray(a.p.n) ? a.p.n : [0, 0], nk = a.p ? a.p.nk || '' : '', op = a.p && a.p.op ? 1 : 0;
        const rx = Math.round(x * 100) / 100, rz = Math.round(z * 100) / 100;
        const bt = lv === 6 ? (m.b | 0) & 3 : 0;
        const fc = typeof m.fc === 'string' && /^#[0-9a-fA-F]{6}$/.test(m.fc) ? m.fc.toLowerCase() : '';
        // 친 시각: 이미 있으면 그대로 · 처음이면 화면이 보낸 친 시각(최근 30일 안) · 없으면 지금
        const cpt = Number.isFinite(+m.pt) && +m.pt <= now + 60000 && +m.pt >= now - 30 * 24 * 3600 * 1000 ? Math.round(+m.pt) : now;
        const pt = row && row.pt > 0 ? row.pt : cpt;
        if (now - pt >= TRAP_AUTO_MS) { if (row) { this.sql.exec('DELETE FROM traps WHERE oh = ?', a.oh); this.broadcast({ t: 'tpx', k: row.k }, null); } ws.serializeAttachment(a); return; }
        this.sql.exec('INSERT OR REPLACE INTO traps(oh, k, lv, x, z, a, b, nk, op, ts, bt, pt, fc) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)', a.oh, k, lv, rx, rz, n[0] | 0, n[1] | 0, nk, op, now, bt, pt, fc);
        try { ws.send(JSON.stringify({ t: 'tpme', k })); } catch {}
        this.broadcast({ t: 'tp', k, lv, x: rx, z: rz, n, nk, op, b: bt, fc }, ws);
      }
      ws.serializeAttachment(a);
      return;
    } else if (m.t === 'rb') {
      // 룰렛 베팅: 이번 판·베팅 시간·한도를 확인하고 모두에게 알려요
      const now = Date.now(), cur = Math.floor(now / RW_ROUND), r = Math.floor(+m.r);
      const b = Array.isArray(m.b) && m.b.length === 5 ? m.b.map(x => Math.floor(+x || 0)) : null;
      const ok = b && r === cur && now - cur * RW_ROUND < RW_BET + RW_GRACE && b.every((x, k) => x >= 0 && x <= RW_CAP[k] && x % 100 === 0) && b.reduce((p, q) => p + q, 0) <= RW_MAX;
      if (ok) {
        a.rb = { r, b }; ws.serializeAttachment(a);
        this.broadcast({ t: 'rbs', r, id: a.id, n: a.p ? a.p.n : [0, 0], nk: a.p ? a.p.nk || '' : '', op: a.p && a.p.op ? 1 : 0, b }, null);
        return;
      }
    } else if (m.t === 'rq') {
      // 룰렛 결과 요청: 베팅 마감 전에는 절대 알려 주지 않아요
      const now = Date.now(), cur = Math.floor(now / RW_ROUND), r = Math.floor(+m.r);
      if (Number.isFinite(r) && r <= cur && r > cur - 2000 && !(r === cur && now - cur * RW_ROUND < RW_BET)) {
        const had = this.rwRes(r, false);
        const s = had != null ? had : this.rwRes(r, true);
        const out = { t: 'rwr', r, s, now };
        if (had == null && r === cur) this.broadcast(out, null); else { try { ws.send(JSON.stringify(out)); } catch {} }
      }
    } else if (m.t === 'gp' && typeof m.id === 'string') {
      // 다른 사람의 수조를 보고 싶다는 요청 → 그 사람에게 전달
      const target = this.findWs(m.id);
      if (target) { try { target.send(JSON.stringify({ t: 'gp', from: a.id })); } catch {} }
    } else if (m.t === 'pf' && typeof m.to === 'string') {
      const target = this.findWs(m.to);
      const d = sanitizeProfile(m.d);
      if (target && d) { try { target.send(JSON.stringify({ t: 'pf', id: a.id, d })); } catch {} }
    }
    ws.serializeAttachment(a);
  }

  findWs(id) {
    for (const w of this.ctx.getWebSockets()) { const a = w.deserializeAttachment(); if (a && a.id === id && !a.full && !a.gone) return w; }
    return null;
  }

  webSocketClose(ws, code) { this.leave(ws); try { ws.close(code === 1005 || code === 1006 ? 1000 : code, 'bye'); } catch {} }
  webSocketError(ws) { this.leave(ws); }

  // 응답이 끊긴 지 오래된 연결(앱 전환·네트워크 끊김으로 닫힘 신호를 못 받은 경우)을 정리
  prune() {
    try { const n0 = Date.now(); if (n0 - (this.lastTpx || 0) > 60000) { this.lastTpx = n0; this.trapExpire(true); } } catch {}
    if (typeof this.ctx.getWebSocketAutoResponseTimestamp !== 'function') return; // 지원 안 되면 정리하지 않음(안전)
    const now = Date.now();
    if (now - (this.lastPrune || 0) < 20000) return;
    this.lastPrune = now;
    for (const w of this.ctx.getWebSockets()) {
      const a = w.deserializeAttachment();
      if (!a || a.full || a.gone) continue;
      let last = a.la || a.t0 || 0;
      try { const ar = this.ctx.getWebSocketAutoResponseTimestamp(w); if (ar) last = Math.max(last, ar.getTime()); } catch {}
      if (last && now - last > 180000) { this.leave(w); try { w.close(4003, 'stale'); } catch {} }
    }
  }

  leave(ws) {
    const a = ws.deserializeAttachment();
    if (a && a.id && !a.gone) { a.gone = true; try { ws.serializeAttachment(a); } catch {} this.broadcast({ t: 'leave', id: a.id }, ws); }
    try { this.chatPrune(); } catch {}
  }

  broadcast(obj, except) {
    const s = JSON.stringify(obj);
    for (const w of this.ctx.getWebSockets()) {
      if (w === except) continue;
      const a = w.deserializeAttachment();
      if (!a || a.full || a.gone) continue;
      try { w.send(s); } catch {}
    }
  }
}

// ---------- 계정 / 저장 ----------
const ID_RE = /^[a-z0-9가-힣_]{3,12}$/;
const PW_MIN = 4, PW_MAX = 40;
const SITE_HOST = 'amollang.com', SITE = 'https://' + SITE_HOST;   // 🏠 대표 주소 (검색·링크·알림 메일 모두 이 주소로)
const BOT_RE = /googlebot|google-inspectiontool|googleother|adsbot-google|mediapartners-google|bingbot|yeti\/|daumoa|duckduckbot|baiduspider|yandexbot|applebot|slurp|facebookexternalhit|facebookcatalog|twitterbot|kakaotalk-scrap|slackbot|discordbot|telegrambot|linkedinbot|pinterestbot|petalbot|crawler|spider/i;   // 검색 로봇·링크 미리보기
const MOVE_MAX_B = 1800000, MOVE_TTL = 15 * 60e3, MOVE_IP_MAX = 12;   // 이전 주소 → 새 주소 이사: 기록 꾸러미 최대 크기 · 보관 15분 · 같은 곳에서 15분에 12번까지
const SAVE_MAX = 300000;           // 저장 데이터 최대 크기(바이트) — 넉넉하게 (실제 저장은 보통 수십 KB 이하)
const BAK_KEEP = 40;               // 계정마다 보관하는 예전 저장본 수 (복구용)
const BAK_GAP = 20 * 60e3;         // 예전 저장본을 남기는 최소 간격 (물고기가 크게 줄면 1분 간격으로도 남김)
const SID_KEEP = 64;               // 서버에 반영된 최근 저장 번호(중복 저장 판별용)
const DSID_KEEP = 80;              // 화면(창)마다 '마지막으로 반영된 저장 번호' — 다른 기기가 아무리 많이 저장해도 밀려나지 않게
const LEGACY_NEW_MS = 5 * 60e3;
// 이 빌드보다 오래된 화면은 저장을 받지 않아요(새로고침 안내). 저장 항목이 바뀌는 업데이트를 할 때마다 올려요.
// 막힌 화면의 기록은 그 기기에 보관됐다가, 새로고침해서 다시 로그인하면 합쳐져요.
const MIN_CV = '2026-12-03x';   // v269: 가방 칸 늘리기가 3만 몰랑으로 바뀌어서 이전 화면(2만 몰랑)의 저장은 새로고침 뒤에 받아요 · v250: 되팔기 기록(gs.ol)
const OWNED_LISTS = ['rods', 'packs', 'floats', 'reels', 'hats', 'pets', 'traps'];  // hats·pets: 출석 보상(꽃게 모자·아기 해달)    // 예전 버전 화면에서 온 저장은 최근 5분 안에 새로 잡은 물고기만 더해요

// ---------- 저장 데이터 안전 합치기 (서버) ----------
// 도감(book)은 늘어나기만 하는 기록이라 서버가 항상 '합집합 + 최댓값'으로 지켜요.
const pj = t => { try { return t ? JSON.parse(t) : null; } catch { return null; } };
function bookUnion(a, b) {
  const o = {}; a = a && typeof a === 'object' ? a : {}; b = b && typeof b === 'object' ? b : {};
  for (const k of new Set([...Object.keys(a), ...Object.keys(b)])) {
    const x = a[k], y = b[k];
    const n = Math.max(x ? +x.n || 0 : 0, y ? +y.n || 0 : 0), best = Math.max(x ? +x.best || 0 : 0, y ? +y.best || 0 : 0);
    if (n > 0 || best > 0) o[k] = { n: Math.max(1, n | 0), best };
  }
  return o;
}
const normItems = a => (Array.isArray(a) ? a : []).filter(o => o && typeof o.id === 'string').map((o, i) => (+o.t ? o : Object.assign({}, o, { t: 1000 + i })));
const ikey = o => o.id + '|' + (+o.t) + '|' + (+o.s);
function itemsUnion(a, b) { const out = [], seen = new Set(); for (const o of [...normItems(a), ...normItems(b)]) { const k = ikey(o); if (!seen.has(k)) { seen.add(k); out.push(o); } } return out; }
// 예전 버전 화면(합치기 기능이 없는 화면)이 보낸 저장:
// 그 화면이 들고 있던 '예전 가방'을 통째로 합치면 이미 판 물고기가 되살아나요(물고기 복제 버그의 원인).
// 그래서 서버 기록은 그대로 두고, 최근 5분 안에 새로 잡은 물고기와 도감만 더해요.
function legacyAddNew(S, D, now) {
  const M = Object.assign({}, S); M.book = bookUnion(S.book, D.book); M.at = now;
  const cut = now - LEGACY_NEW_MS;
  const add = (sa, da) => { const out = normItems(sa), ks = new Set(out.map(ikey)); for (const o of normItems(da)) { const t = +o.t; if (t > cut && t <= now + 60e3 && !ks.has(ikey(o))) { ks.add(ikey(o)); out.push(o); } } return out; };
  M.tank = add(S.tank, D.tank);
  M.gs = Object.assign({}, S.gs || {}); M.gs.bag = add((S.gs || {}).bag, (D.gs || {}).bag);
  return M;
}
// 관리자 '합쳐 넣기'용: 두 기록의 물고기·도감·장비를 모두 합쳐요
function legacyMerge(S, D) {
  const M = Object.assign({}, S, D);
  M.book = bookUnion(S.book, D.book);
  M.tank = itemsUnion(S.tank, D.tank);
  M.mail = mergeMail(S.mail, D.mail);
  const sg = S.gs || {}, dg = D.gs || {};
  M.gs = Object.assign({}, sg, dg, {
    money: Math.max(+sg.money || 0, +dg.money || 0),
    rods: [...new Set([...(sg.rods || []), ...(dg.rods || [])])],
    packs: [...new Set([...(sg.packs || []), ...(dg.packs || [])])],
    floats: [...new Set([...(sg.floats || []), ...(dg.floats || [])])],
    tankUp: Math.max(sg.tankUp | 0, dg.tankUp | 0),
    foodUp: Math.max(sg.foodUp | 0, dg.foodUp | 0),
    freeLot: Math.max(sg.freeLot | 0, dg.freeLot | 0),
    reels: [...new Set([...(sg.reels || []), ...(dg.reels || [])])],
    hats: [...new Set([...(sg.hats || []), ...(dg.hats || [])])],
    pets: [...new Set([...(sg.pets || []), ...(dg.pets || [])])],
    traps: [...new Set([...(sg.traps || []), ...(dg.traps || [])])],
    bag: itemsUnion(sg.bag, dg.bag),
  });
  olApplyS(M.gs, olMerge(sg.ol, dg.ol));
  return M;
}
function saveSum(d) {
  if (!d) return null; const g = d.gs || {};
  const L = k => (Array.isArray(g[k]) ? g[k] : []).map(x => x | 0).filter(x => x > 0).sort((x, y) => x - y);
  return { book: d.book ? Object.keys(d.book).length : 0, tank: Array.isArray(d.tank) ? d.tank.length : 0, bag: Array.isArray(g.bag) ? g.bag.length : 0, food: Array.isArray(g.food) ? g.food.length : 0, money: +g.money || 0, at: +d.at || 0,
    gear: { rods: L('rods'), rod: g.rod | 0, packs: L('packs'), pack: g.pack | 0, floats: L('floats'), float: g.float | 0, reels: L('reels'), reel: g.reel | 0, tankUp: g.tankUp | 0, freeLot: g.freeLot | 0, lotPend: !!g.lotPend, traps: L('traps'), bt7: g.bt7 | 0, btR: g.btR | 0, tbr: g.tbr | 0, tbp: g.tbp | 0 } };
}
const dsidOut = t => { const o = pj(t) || {}, r = {}; for (const k in o) r[k] = o[k].s; return r; };
// 산 물건(낚싯대·가방·찌·릴·수조 크기)은 어떤 저장으로도 줄어들지 않게 지켜요.
// 예전 화면은 새로 생긴 항목(찌·릴 등)을 몰라서 그 항목 없이 저장해요 → 서버에 있던 값을 그대로 이어 붙여요.
// 되팔기 기록: 물건마다 산·판 횟수 (홀수 = 가짐 · 짝수 = 되팖). 두 기록을 합칠 땐 큰 값
function olClean(x) { const o = {}; if (x && typeof x === 'object') for (const k of Object.keys(x)) { const v = x[k] | 0; if (/^(rods|packs|floats|reels|traps|tank|food):\d+$/.test(k) && v > 0) o[k] = Math.min(1e6, v); } return o; }
function olMerge(a, b) { const o = olClean(a), y = olClean(b); for (const k of Object.keys(y)) o[k] = Math.max(o[k] | 0, y[k]); return o; }
const olSold = (ol, k) => { const n = ol[k] | 0; return n > 0 && n % 2 === 0; };
// 되판 물건은 목록에서 빼요 (수조는 맨 위 단계부터)
function olApplyS(g, ol) {
  if (!Object.keys(ol).length) return;
  g.ol = ol;
  for (const k of ['rods', 'packs', 'floats', 'reels', 'traps']) if (Array.isArray(g[k])) g[k] = g[k].filter(x => !olSold(ol, k + ':' + (x | 0)));
  let tu = g.tankUp | 0; while (tu > 0 && olSold(ol, 'tank:' + tu)) tu--; g.tankUp = tu;
  if ('foodUp' in g) { let fu = g.foodUp | 0; while (fu > 0 && olSold(ol, 'food:' + fu)) fu--; g.foodUp = fu; }
  if (Array.isArray(g.rods) && !g.rods.includes(g.rod | 0)) g.rod = Math.max(1, ...g.rods.map(x => x | 0));
  for (const [k, e] of [['packs', 'pack'], ['floats', 'float'], ['reels', 'reel']]) if ((g[e] | 0) && !(Array.isArray(g[k]) && g[k].includes(g[e] | 0))) g[e] = 0;
}
function keepOwned(old, d) {
  if (!old || typeof old !== 'object') return d;
  for (const k of Object.keys(old)) if (!(k in d)) d[k] = old[k];
  const og = old.gs && typeof old.gs === 'object' ? old.gs : null; if (!og) return d;
  const g = d.gs = Object.assign({}, d.gs || {});
  for (const k of Object.keys(og)) if (!(k in g)) g[k] = og[k];
  for (const k of OWNED_LISTS) { const u = [...new Set([...(Array.isArray(og[k]) ? og[k] : []), ...(Array.isArray(g[k]) ? g[k] : [])].map(x => x | 0))].filter(x => x > 0).sort((a, b) => a - b); if (u.length) g[k] = u; }
  g.tankUp = Math.max(og.tankUp | 0, g.tankUp | 0);
  if ('foodUp' in og || 'foodUp' in g) g.foodUp = Math.max(og.foodUp | 0, g.foodUp | 0);
  olApplyS(g, olMerge(og.ol, g.ol));
  if (old.mail || d.mail) d.mail = mergeMail(old.mail, d.mail);
  return d;
}
// 선물 우편함: 같은 선물(id)은 하나로, '읽음'은 한 번 읽으면 계속 읽음 — 어느 화면이 저장해도 선물 목록이 줄지 않게
function mergeMail(a, b) {
  const m = new Map();
  for (const x of [...(Array.isArray(a) ? a : []), ...(Array.isArray(b) ? b : [])]) {
    if (!x || typeof x.id !== 'string') continue;
    const o = m.get(x.id); if (o) { o.seen = (o.seen | 0) || (x.seen | 0) ? 1 : 0; } else m.set(x.id, Object.assign({}, x));
  }
  return [...m.values()].sort((p, q) => (p.ts || 0) - (q.ts || 0)).slice(-40);
}
const GIFT_LIM = { money: 1000000, lot: 100, tank: 15, bait: 10000 };
function cleanGift(b) {
  const ints = (a, lo, hi) => [...new Set((Array.isArray(a) ? a : []).map(x => x | 0).filter(x => x >= lo && x <= hi))].sort((x, y) => x - y);
  const it = {
    money: Math.max(0, Math.min(GIFT_LIM.money, Math.floor(Number(b.money) || 0))),
    lot: Math.max(0, Math.min(GIFT_LIM.lot, Math.floor(Number(b.lot) || 0))),
    tank: Math.max(0, Math.min(GIFT_LIM.tank, Math.floor(Number(b.tank) || 0))),
    floats: ints(b.floats, 1, 3), reels: ints(b.reels, 1, 2), rods: ints(b.rods, 1, 7), traps: ints(b.traps, 2, 6),
    bt7: Math.max(0, Math.min(GIFT_LIM.bait, Math.floor(Number(b.bt7) || 0))), btR: Math.max(0, Math.min(GIFT_LIM.bait, Math.floor(Number(b.btR) || 0))),
    tbr: Math.max(0, Math.min(GIFT_LIM.bait, Math.floor(Number(b.tbr) || 0))), tbp: Math.max(0, Math.min(GIFT_LIM.bait, Math.floor(Number(b.tbp) || 0))),
    // 잃어버린 물고기 되찾아 주기: [{id, s(cm), to:'bag'|'tank'}] 최대 30마리
    fish: (Array.isArray(b.fish) ? b.fish : []).slice(0, 30).map(f => ({ id: String((f && f.id) || ''), s: Math.round((Number(f && f.s) || 0) * 10) / 10, to: f && f.to === 'tank' ? 'tank' : 'bag' }))
      .filter(f => /^[a-z0-9_]{1,32}$/.test(f.id) && f.s >= 1 && f.s <= 2000),
  };
  const msg = String(b.msg || '').replace(/[\u0000-\u001f]/g, ' ').trim().slice(0, 200);
  const any = it.money || it.lot || it.tank || it.floats.length || it.reels.length || it.rods.length || it.traps.length || it.bt7 || it.btR || it.tbr || it.tbp || it.fish.length;
  return any || msg ? { it, msg } : null;
}
function applyGift(d, gift, now, gid) {
  const g = d.gs = Object.assign({}, d.gs || {}), it = gift.it;
  g.money = Math.max(0, (+g.money || 0) + it.money);
  g.freeLot = Math.max(0, (g.freeLot | 0) + it.lot);
  const ol0 = olClean(g.ol), tu0 = g.tankUp | 0;
  g.tankUp = Math.min(GIFT_LIM.tank, (g.tankUp | 0) + it.tank);
  for (const [k, add] of [['floats', it.floats], ['reels', it.reels], ['rods', it.rods], ['traps', it.traps || []]]) if (add.length) g[k] = [...new Set([...(Array.isArray(g[k]) ? g[k] : []), ...add])].sort((a, b) => a - b);
  { const ol = ol0; for (const [k, add] of [['floats', it.floats], ['reels', it.reels], ['rods', it.rods], ['traps', it.traps || []]]) for (const x of add) if (olSold(ol, k + ':' + x)) ol[k + ':' + x]++;
    for (let L = tu0 + 1; L <= (g.tankUp | 0); L++) if (olSold(ol, 'tank:' + L)) ol['tank:' + L]++;
    if (Object.keys(ol).length) g.ol = ol; }
  for (const k of ['bt7', 'btR', 'tbr', 'tbp']) if (it[k]) g[k] = Math.max(0, (g[k] | 0) + it[k]);
  if (it.fish && it.fish.length) {
    // 새 물고기는 시각(t)을 겹치지 않게 붙여서, 게임 화면의 3-way 합치기에서 '새로 생긴 물고기'로 그대로 들어가요
    const bag = g.bag = Array.isArray(g.bag) ? g.bag.slice() : [], tank = d.tank = Array.isArray(d.tank) ? d.tank.slice() : [];
    const used = new Set([...bag, ...tank].map(o => o && o.id + '|' + o.t + '|' + o.s));
    let tt = now;
    for (const f of it.fish) { let o; do { o = { id: f.id, s: f.s, t: tt++ }; } while (used.has(o.id + '|' + o.t + '|' + o.s)); used.add(o.id + '|' + o.t + '|' + o.s); (f.to === 'tank' ? tank : bag).push(o); }
  }
  d.mail = mergeMail(d.mail, [{ id: gid, ts: now, msg: gift.msg, it, seen: 0 }]);
  d.at = now;
  return d;
}
function ownedSum(d) { const g = (d && d.gs) || {}; return { rods: g.rods || [], packs: g.packs || [], floats: g.floats || [], reels: g.reels || [], tankUp: g.tankUp | 0, float: g.float | 0, reel: g.reel | 0 }; }
const fishCount = d => { const x = saveSum(d); return x ? x.tank + x.bag : 0; };
const SESSION_DAYS = 60;
const PBKDF2_ITER = 50000;
const enc = new TextEncoder();
const hex = buf => [...new Uint8Array(buf)].map(b => b.toString(16).padStart(2, '0')).join('');
const randHex = n => hex(crypto.getRandomValues(new Uint8Array(n)));
// 임시 비밀번호: 헷갈리는 글자(0·o·1·l·i)를 뺀 소문자+숫자 8자리 · 3일 동안만 쓸 수 있어요
const PWREQ_KEEP_DAYS = 14, PWREQ_LOG_DAYS = 30;
const PHONE_RE = /^01[016789]\d{7,8}$/;
// 📧 아이디·비밀번호 찾기는 휴대폰 번호 대신 이메일 주소로 받아요
const EMAIL_RE = /^[^\s@<>"'(),;:]{1,64}@[a-z0-9-]+(\.[a-z0-9-]+)*\.[a-z]{2,24}$/;
const cleanEmail = v => String(v ?? '').trim().toLowerCase().slice(0, 120);
const emailMask = e => { const at = e.indexOf('@'); if (at < 1) return '***'; const u = e.slice(0, at); return (u.length <= 2 ? u[0] + '*' : u[0] + '*'.repeat(Math.min(6, u.length - 2)) + u[u.length - 1]) + e.slice(at); };
const phoneMask = p => p.length === 11 ? `${p.slice(0, 3)}-****-${p.slice(7)}` : `${p.slice(0, 3)}-***-${p.slice(6)}`;
const phoneFmt = p => p.length === 11 ? `${p.slice(0, 3)}-${p.slice(3, 7)}-${p.slice(7)}` : `${p.slice(0, 3)}-${p.slice(3, 6)}-${p.slice(6)}`;
const TMP_PW_CH = 'abcdefghjkmnpqrstuvwxyz23456789', TMP_PW_DAYS = 3;
function tmpPw(n = 8) { let o = ''; while (o.length < n) { for (const b of crypto.getRandomValues(new Uint8Array(16))) { if (b < 248 && o.length < n) o += TMP_PW_CH[b % TMP_PW_CH.length]; } } return o; }
// 🔐 계정 찾기 질문: 질문은 캐릭터 이름을 아는 사람에게 보여요 · 답은 비밀번호처럼 되돌릴 수 없게 저장 (띄어쓰기·대소문자 무시)
const Q_MIN = 2, Q_MAX = 40, A_MAX = 30, Q_FAIL_MAX = 5, Q_LOCK_MS = 30 * 60e3, ACQ_KEEP_DAYS = 30;
const cleanQ = v => String(v ?? '').replace(/[\u0000-\u001f<>]/g, '').replace(/\s+/g, ' ').trim().slice(0, Q_MAX);
const normA = v => String(v ?? '').normalize('NFC').replace(/[\u0000-\u001f]/g, '').replace(/\s+/g, '').toLowerCase().slice(0, A_MAX);
const normNick = t => String(t ?? '').normalize('NFC').replace(/\s+/g, '').toLowerCase();
const ID_NEW_RE = /^[a-z0-9가-힣]{3,12}$/;
// 저장 기록의 name 묶음 → 이름 글자 (운영자 이름 포함)
function nickOfObj(o) { return o && typeof o === 'object' ? (nameStr(o) || (typeof o.nk === 'string' ? cleanNickOp(o.nk) || '' : '')) : ''; }
// 계정 찾기 질문의 답: 서버 비밀값(ADMIN_KEY)으로 만든 열쇠로 암호화 (주인이 아이디·비밀번호를 다시 넣었을 때만 보여 줘요)
async function qaKey(env) { if (!env.ADMIN_KEY) return null; const raw = await crypto.subtle.digest('SHA-256', enc.encode('amollang-qa-v1:' + env.ADMIN_KEY)); return crypto.subtle.importKey('raw', raw, 'AES-GCM', false, ['encrypt', 'decrypt']); }
async function qaEnc(env, text) { try { const k = await qaKey(env); if (!k) return ''; const iv = crypto.getRandomValues(new Uint8Array(12)); const ct = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, k, enc.encode(String(text))); return hex(iv) + ':' + hex(ct); } catch { return ''; } }
async function qaDec(env, sv) { try { const k = await qaKey(env); if (!k || !sv) return null; const [a, b] = String(sv).split(':'); const u = h => new Uint8Array(h.match(/../g).map(x => parseInt(x, 16))); return new TextDecoder().decode(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: u(a) }, k, u(b))); } catch { return null; } }
const rawA = v => String(v ?? '').replace(/[\u0000-\u001f]/g, '').replace(/\s+/g, ' ').trim().slice(0, A_MAX);
const mailMask = e => { e = String(e || ''); const at = e.indexOf('@'); if (at < 1) return ''; const u = e.slice(0, at), d = e.slice(at + 1), dot = d.lastIndexOf('.'); const m = x => x.length <= 2 ? x[0] + '*' : x[0] + '*'.repeat(Math.min(5, x.length - 2)) + x[x.length - 1]; return m(u) + '@' + (dot > 0 ? m(d.slice(0, dot)) + d.slice(dot) : d); };
function nickOfName(t) { const o = pj(t); return o && typeof o === 'object' ? (nameStr(o) || (typeof o.nk === 'string' ? cleanNickOp(o.nk) || '' : '')) : ''; }
async function hashPw(pw, saltHex) {
  const key = await crypto.subtle.importKey('raw', enc.encode(pw), 'PBKDF2', false, ['deriveBits']);
  const salt = new Uint8Array(saltHex.match(/../g).map(h => parseInt(h, 16)));
  return hex(await crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt, iterations: PBKDF2_ITER }, key, 256));
}
function sameStr(a, b) { if (a.length !== b.length) return false; let r = 0; for (let i = 0; i < a.length; i++) r |= a.charCodeAt(i) ^ b.charCodeAt(i); return r === 0; }
const J = (obj, status = 200) => Response.json(obj, { status, headers: { 'cache-control': 'no-store' } });

export class Vault extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.sql = ctx.storage.sql;
    this.sql.exec(`CREATE TABLE IF NOT EXISTS users(id TEXT PRIMARY KEY, salt TEXT, hash TEXT, data TEXT, created INTEGER, updated INTEGER, fails INTEGER DEFAULT 0, lock_until INTEGER DEFAULT 0);
      CREATE TABLE IF NOT EXISTS sessions(token TEXT PRIMARY KEY, id TEXT, exp INTEGER);`);
    // 저장 번호(rev)·최근 저장 기록(sids): 여러 기기/창이 서로의 기록을 덮어쓰지 않게 해요
    const cols = new Set(this.sql.exec('PRAGMA table_info(users)').toArray().map(r => r.name));
    if (!cols.has('rev')) this.sql.exec('ALTER TABLE users ADD COLUMN rev INTEGER DEFAULT 0');
    if (!cols.has('sids')) this.sql.exec('ALTER TABLE users ADD COLUMN sids TEXT');
    if (!cols.has('dsid')) this.sql.exec('ALTER TABLE users ADD COLUMN dsid TEXT');
    // 마지막 접속(seen): 로그인·기록 불러오기·저장 때 갱신 (관리자 선물·복구는 바꾸지 않아요)
    if (!cols.has('seen')) this.sql.exec('ALTER TABLE users ADD COLUMN seen INTEGER DEFAULT 0');
    // 임시 비밀번호(tmp_exp): 관리자가 발급하면 그 시각까지만 쓸 수 있고, 로그인하면 새 비밀번호를 정해야 해요 (0 = 임시 비밀번호 아님)
    if (!cols.has('tmp_exp')) this.sql.exec('ALTER TABLE users ADD COLUMN tmp_exp INTEGER DEFAULT 0');
    // 🔐 계정 찾기 질문(qq) · 답(qsalt·qhash) · 답 틀린 횟수(qfail)·잠금(qlock) · 스스로 받은 임시 비밀번호(tsalt·thash·texp)
    for (const [c, t] of [['qq', "TEXT DEFAULT ''"], ['qsalt', "TEXT DEFAULT ''"], ['qhash', "TEXT DEFAULT ''"], ['qfail', 'INTEGER DEFAULT 0'], ['qlock', 'INTEGER DEFAULT 0'], ['tsalt', "TEXT DEFAULT ''"], ['thash', "TEXT DEFAULT ''"], ['texp', 'INTEGER DEFAULT 0'], ['email', "TEXT DEFAULT ''"], ['qenc', "TEXT DEFAULT ''"], ['nmk', 'TEXT']]) if (!cols.has(c)) this.sql.exec(`ALTER TABLE users ADD COLUMN ${c} ${t}`);
    // ✉️ 계정 관련 문의: 완료하면 이메일 주소는 지워요 · 30일 뒤 자동 삭제
    this.sql.exec('CREATE TABLE IF NOT EXISTS move(code TEXT PRIMARY KEY, d TEXT, exp INTEGER, ip TEXT)');
    this.sql.exec("CREATE TABLE IF NOT EXISTS acq(rid TEXT PRIMARY KEY, email TEXT, txt TEXT, ts INTEGER, st TEXT DEFAULT 'wait', dts INTEGER DEFAULT 0)");
    if (!new Set(this.sql.exec('PRAGMA table_info(acq)').toArray().map(r => r.name)).has('ids')) this.sql.exec("ALTER TABLE acq ADD COLUMN ids TEXT DEFAULT ''");
    this.qByIp = new Map(); this.acqByIp = new Map(); this.nameByIp = new Map(); this.mailFail = new Map();
    try { this.sql.exec('CREATE INDEX IF NOT EXISTS users_nmk ON users(nmk)'); } catch {}
    this.sql.exec('CREATE TABLE IF NOT EXISTS baks(id TEXT, ts INTEGER, why TEXT, data TEXT, PRIMARY KEY(id, ts))');
    this.sql.exec('CREATE TABLE IF NOT EXISTS ops(id TEXT PRIMARY KEY, ts INTEGER)');
    // 🔑 임시 비밀번호 요청: 이메일 주소는 메일을 보내고 '완료'하면 바로 지우고, 처리 안 한 요청은 14일 뒤 자동으로 지워요
    // 🪪 아이디 찾기 요청: 캐릭터 이름 + 이메일 주소 (보관 규칙은 비밀번호 요청과 같아요) · phone 칸은 예전 요청용으로만 남겨 둬요
    this.sql.exec("CREATE TABLE IF NOT EXISTS idreq(rid TEXT PRIMARY KEY, nick TEXT, phone TEXT, ts INTEGER, st TEXT DEFAULT 'wait', dts INTEGER DEFAULT 0)");
    this.sql.exec("CREATE TABLE IF NOT EXISTS pwreq(rid TEXT PRIMARY KEY, id TEXT, phone TEXT, memo TEXT, ts INTEGER, st TEXT DEFAULT 'wait', dts INTEGER DEFAULT 0)");
    for (const t of ['idreq', 'pwreq']) { const cs = new Set(this.sql.exec(`PRAGMA table_info(${t})`).toArray().map(c => c.name)); if (!cs.has('email')) this.sql.exec(`ALTER TABLE ${t} ADD COLUMN email TEXT DEFAULT ''`); }
    this.sql.exec('CREATE TABLE IF NOT EXISTS gifts(gid TEXT PRIMARY KEY, ts INTEGER, target TEXT, n INTEGER, items TEXT, msg TEXT)');
    this.adminFail = new Map();
    this.regByIp = new Map();
    this.pwReqByIp = new Map();
    this.idReqByIp = new Map();
    this.sql.exec('CREATE TABLE IF NOT EXISTS hof(id TEXT PRIMARY KEY, s REAL, n TEXT, ts INTEGER, ip TEXT)');
    // 기록 주인(k: a_계정 또는 g_기기): 이름을 바꾸면 그 사람 기록의 이름도 함께 바꿔요
    if (!new Set(this.sql.exec('PRAGMA table_info(hof)').toArray().map(r => r.name)).has('k')) this.sql.exec('ALTER TABLE hof ADD COLUMN k TEXT');
    this.hofByIp = new Map();
    this.lgByIp = new Map();
    this._lg = null;
    ctx.blockConcurrencyWhile(async () => { try { this._lg = (await ctx.storage.get('legend')) || null; } catch {} });
    this.sql.exec('CREATE TABLE IF NOT EXISTS collectors(k TEXT PRIMARY KEY, n TEXT, c INTEGER, ts INTEGER, ip TEXT)');
    this.sql.exec('CREATE TABLE IF NOT EXISTS board(id INTEGER PRIMARY KEY AUTOINCREMENT, ts INTEGER, name TEXT, text TEXT, dk TEXT, ip TEXT)');
    // 💬 게시판 댓글: 운영자 계정(관리자 페이지에서 등록한 계정)만 달 수 있어요
    this.sql.exec('CREATE TABLE IF NOT EXISTS breply(rid INTEGER PRIMARY KEY AUTOINCREMENT, pid INTEGER, ts INTEGER, name TEXT, text TEXT, uid TEXT)');
  }
  newSession(id) {
    const token = randHex(24), exp = Date.now() + SESSION_DAYS * 864e5;
    this.sql.exec('INSERT INTO sessions(token, id, exp) VALUES (?, ?, ?)', token, id, exp);
    return token;
  }
  who(token) {
    if (typeof token !== 'string' || !/^[0-9a-f]{48}$/.test(token)) return null;
    const r = this.sql.exec('SELECT id, exp FROM sessions WHERE token = ?', token).toArray()[0];
    if (!r || r.exp < Date.now()) return null;
    return r.id;
  }
  // 덮어쓰기 전에 예전 저장본을 남겨요 (계정마다 최근 BAK_KEEP개)
  bak(id, oldText, now, why, force) {
    if (!oldText) return;
    const last = this.sql.exec('SELECT MAX(ts) AS t FROM baks WHERE id = ?', id).toArray()[0];
    const gap = last && last.t ? now - last.t : Infinity;
    if (why !== 'before-restore' && gap < (force ? 60e3 : BAK_GAP)) return;
    this.sql.exec('INSERT OR REPLACE INTO baks(id, ts, why, data) VALUES (?, ?, ?, ?)', id, now, why, oldText);
    this.sql.exec('DELETE FROM baks WHERE id = ? AND ts NOT IN (SELECT ts FROM baks WHERE id = ? ORDER BY ts DESC LIMIT ?)', id, id, BAK_KEEP);
  }
  // 계정의 지금 기록 + 예전 저장본(최대 BAK_KEEP개)에서: 썼던 이름들 · 도감 최고 크기 · 내가 올린 명예의 전당 크기
  userHist(uid) {
    const names = new Set(), mine = new Map(), best = new Map();
    const add = (m, id, v) => { const x = Math.round(Number(v) * 10) / 10; if (!(x > 0)) return; let st = m.get(id); if (!st) m.set(id, st = new Set()); st.add(x); };
    const rows = this.sql.exec('SELECT data FROM users WHERE id = ?', uid).toArray().concat(this.sql.exec('SELECT data FROM baks WHERE id = ?', uid).toArray());
    let cur = '';
    rows.forEach((r, i) => {
      const d = pj(r.data); if (!d || typeof d !== 'object') return;
      const nm = nameStr(d.name); if (nm) { names.add(nm); if (i === 0) cur = nm; }
      if (d.book && typeof d.book === 'object') for (const [id, v] of Object.entries(d.book)) if (v && SPECIES_MAX[id]) add(best, id, v.best);
      if (d.hm && typeof d.hm === 'object') for (const [id, v] of Object.entries(d.hm)) if (SPECIES_MAX[id]) add(mine, id, v);
    });
    return { names, mine, best, cur };
  }
  // 주인 표시가 없는 예전 기록 중 '이 사람 것'이 확실한 기록을 찾아요
  //  · '내가 명예의 전당에 올린 크기'(hm)와 똑같으면 내 기록 (같은 크기로는 기록을 갈아치울 수 없어요)
  //  · 도감 최고 크기만 같을 때는(최대 크기는 여러 명이 같을 수 있어요) 그때 쓰던 이름(계정의 예전 저장본에서 확인)까지 같아야 해요
  //    (IP는 여러 사람이 함께 쓰는 경우가 있어 증거로 쓰지 않아요)
  legacyRows(h, ip, cMine, cBest) {
    const out = [];
    const near = (st, x) => !!st && [...st].some(y => Math.abs(y - x) < 0.05);
    for (const r of this.sql.exec("SELECT id, s, n, ip FROM hof WHERE k IS NULL OR k = ''").toArray()) {
      if (near(h && h.mine.get(r.id), r.s) || near(cMine && cMine.get(r.id), r.s)) { out.push(r.id); continue; }
      if (!(near(h && h.best.get(r.id), r.s) || near(cBest && cBest.get(r.id), r.s))) continue;
      if (!!h && h.names.has(r.n) && r.n !== '익명의 낚시꾼') out.push(r.id);
    }
    return out;
  }
  // 운영자 계정이면 운영자 닉네임 허용
  isOp(token) { const u = this.who(token); return !!u && !!this.sql.exec('SELECT id FROM ops WHERE id = ?', u).toArray()[0]; }
  nameOf(body) { const n = cleanNick(body && body.name); if (n) return n; if (body && body.token && this.isOp(body.token)) return cleanNickOp(body.name) || ''; return ''; }
  // 명예의 전당 주인 열쇠 확인: 계정(a_)은 로그인 토큰이 맞아야 해요
  ownKey(k, token) {
    k = String(k || '');
    if (!/^(a_[a-z0-9가-힣_]{3,12}|g_[a-z0-9]{12,20})$/.test(k)) return null;
    if (k.startsWith('a_') && this.who(token) !== k.slice(2)) return null;
    return k;
  }
  legendNow(now) { const lg = this._lg; return lg && lg.until > now ? { n: lg.n, id: lg.id, s: lg.s, left: lg.until - now, ts: lg.ts || 0, rec: lg.rec ? 1 : 0 } : null; }
  // 이번에 잡은 크기가 명예의 전당 최장 기록인가요? (기록이 먼저 올라갔어도 3분 안의 같은 사람·같은 크기면 기록으로 봐요)
  isRecord(id, sz, name, now) {
    const row = this.sql.exec('SELECT s, n, ts FROM hof WHERE id = ?', id).toArray()[0];
    return !row || row.s < sz || (row.s === sz && row.n === name && now - (row.ts || 0) < 3 * 60 * 1000);
  }
  colTop() { return this.sql.exec('SELECT n, MAX(c) AS c, MIN(ts) AS ts FROM collectors GROUP BY n ORDER BY c DESC, ts ASC LIMIT 5').toArray(); }
  // 명예의 전당·도감왕 결과를 15초 동안 기억해서 DB를 덜 읽어요 (기록이 바뀌면 바로 새로 계산)
  topCached(now) { if (!this._topC || now - this._topC.at > HOF_CACHE_MS) this._topC = { at: now, v: this.colTop() }; return this._topC.v; }
  hofCached(now) { if (!this._hofC || now - this._hofC.at > HOF_CACHE_MS) this._hofC = { at: now, v: this.sql.exec('SELECT id, s, n, ts FROM hof').toArray() }; return this._hofC.v; }
  // 📧 아이디·비밀번호 찾기 요청이 오면 운영자에게 메일로 알려요 (Resend · 비밀값 RESEND_API_KEY + NOTIFY_EMAIL이 있을 때만)
  //   회원 이메일 주소는 알림 메일에 일부를 가려서 넣어요(전체 주소는 관리자 페이지에서만) · 하루 40통까지
  async notifyAdmin(subject, lines, origin, test, replyTo) {
    const key = this.env.RESEND_API_KEY, to = String(this.env.NOTIFY_EMAIL || '').trim();
    if (!key || !to) return { ok: false, why: 'RESEND_API_KEY 또는 NOTIFY_EMAIL 비밀값이 아직 없어요' };
    const day = new Date(Date.now() + 9 * 3600e3).toISOString().slice(0, 10);
    if (!this.mailCnt || this.mailCnt.d !== day) this.mailCnt = { d: day, n: 0 };
    if (!test && this.mailCnt.n >= 40) return { ok: false, why: '오늘 보낼 수 있는 알림 메일(40통)을 다 썼어요' };
    this.mailCnt.n++;
    const esc = t => String(t).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
    const link = origin ? origin + '/admin.html' : '';
    const text = lines.join('\n') + (link ? `\n\n관리자 페이지: ${link}` : '');
    const html = `<div style="font-family:sans-serif;font-size:15px;line-height:1.7;color:#1d2a44">${lines.map(l => `<div>${esc(l)}</div>`).join('')}${link ? `<p style="margin-top:16px"><a href="${esc(link)}" style="background:#2f6bd8;color:#fff;padding:10px 16px;border-radius:10px;text-decoration:none;font-weight:700">관리자 페이지 열기</a></p>` : ''}<p style="color:#8a94a6;font-size:12px;margin-top:18px">아몰랑아일랜드 서버가 보낸 자동 알림이에요.</p></div>`;
    try {
      const r = await fetch('https://api.resend.com/emails', { method: 'POST', headers: { Authorization: `Bearer ${key}`, 'content-type': 'application/json' },
        body: JSON.stringify(Object.assign({ from: this.env.NOTIFY_FROM || '아몰랑아일랜드 <onboarding@resend.dev>', to: [to], subject, text, html }, replyTo ? { reply_to: replyTo } : {})) });
      if (r.ok) return { ok: true };
      const j = await r.json().catch(() => ({})); return { ok: false, why: `메일 서비스 오류 ${r.status}${j && j.message ? ' · ' + j.message : ''}` };
    } catch (e) { return { ok: false, why: '메일 서비스에 연결하지 못했어요' }; }
  }
  // 🏷️ 캐릭터 이름 목록(nmk) 채우기: 아직 비어 있는 계정만 한 번
  nmkFill() {
    if (this._nmkOk) return; this._nmkOk = true;
    for (const r of this.sql.exec("SELECT id, json_extract(data, '$.name') AS nm FROM users WHERE nmk IS NULL").toArray()) this.sql.exec('UPDATE users SET nmk = ? WHERE id = ?', normNick(nickOfName(r.nm)), r.id);
  }
  nameTaken(n, uid) { if (!n) return false; this.nmkFill(); return !!this.sql.exec('SELECT 1 AS x FROM users WHERE nmk = ? AND id != ? LIMIT 1', n, uid || '').toArray()[0]; }
  freeRandName(uid) { for (let i = 0; i < 400; i++) { const a = Math.floor(Math.random() * NAME_ADJ.length), b = Math.floor(Math.random() * NAME_NOUN.length); if (!this.nameTaken(normNick(NAME_ADJ[a] + ' ' + NAME_NOUN[b]), uid)) return { a, b }; } return { a: Math.floor(Math.random() * NAME_ADJ.length), b: Math.floor(Math.random() * NAME_NOUN.length) }; }
  // 비밀번호 다시 확인 (틀리면 로그인과 같은 잠금)
  async pwOk(row, pw, now) {
    if (row.lock_until > now) return { error: `비밀번호를 여러 번 틀렸어요. ${Math.ceil((row.lock_until - now) / 60000)}분 뒤에 다시 해 주세요`, code: 429 };
    if (sameStr(await hashPw(String(pw ?? ''), row.salt), row.hash)) { this.sql.exec('UPDATE users SET fails = 0, lock_until = 0 WHERE id = ?', row.id); return { ok: true }; }
    const fails = (row.fails || 0) + 1;
    this.sql.exec('UPDATE users SET fails = ?, lock_until = ? WHERE id = ?', fails >= 5 ? 0 : fails, fails >= 5 ? now + 5 * 60e3 : 0, row.id);
    return { error: '아이디 또는 비밀번호가 맞지 않아요', code: 401 };
  }
  // 같은 곳(IP)에서 ms 동안 n번까지
  lim(m, k, n, ms, now) { const l = (m.get(k) || []).filter(x => now - x < ms); if (l.length >= n) return false; l.push(now); m.set(k, l); return true; }
  // 질문의 답 확인 (5번 틀리면 30분 잠금)
  async qCheck(r, a, now) {
    if ((r.qlock || 0) > now) return { error: `답을 여러 번 틀렸어요. ${Math.ceil((r.qlock - now) / 60000)}분 뒤에 다시 해 주세요`, code: 429 };
    const v = normA(a); if (!v) return { error: '질문의 답을 적어 주세요', code: 400 };
    if (sameStr(await hashPw(v, r.qsalt), r.qhash)) { this.sql.exec('UPDATE users SET qfail = 0, qlock = 0 WHERE id = ?', r.id); return { ok: true }; }
    const f = (r.qfail | 0) + 1, lock = f >= Q_FAIL_MAX;
    this.sql.exec('UPDATE users SET qfail = ?, qlock = ? WHERE id = ?', lock ? 0 : f, lock ? now + Q_LOCK_MS : 0, r.id);
    return { error: lock ? `답을 ${Q_FAIL_MAX}번 틀려서 30분 동안 잠겼어요. 잠시 뒤에 다시 해 주세요` : `답이 맞지 않아요 (남은 기회 ${Q_FAIL_MAX - f}번)`, code: lock ? 429 : 401 };
  }
  mailLater(p) { try { this.ctx.waitUntil(p); } catch { p.catch(() => {}); } }
  async fetch(request) {
    const url = new URL(request.url);
    const op = url.pathname.split('/').pop();
    let body = {};
    try { const text = await request.text(); if (op === 'move-put' ? new TextEncoder().encode(text).length > MOVE_MAX_B : text.length > SAVE_MAX + 2000) return J({ error: '데이터가 너무 커요' }, 413); body = text ? JSON.parse(text) : {}; } catch { return J({ error: '잘못된 요청' }, 400); }
    const now = Date.now();
    const ip = request.headers.get('x-ip') || '';
    const origin = request.headers.get('x-origin') || '';

    // 🚚 이사: 이전 주소 화면이 이 기기 기록을 맡기고(move-put) → 새 주소 화면이 한 번만 찾아가요(move-get)
    if (op === 'move-put' || op === 'move-get') {
      this.sql.exec('DELETE FROM move WHERE exp < ?', now);
      if (op === 'move-put') {
        const d = body.d;
        if (!d || typeof d !== 'object' || Array.isArray(d)) return J({ error: '옮길 기록이 없어요' }, 400);
        const ks = Object.keys(d);
        if (!ks.length || ks.length > 400 || ks.some(k => typeof k !== 'string' || k.length > 120 || typeof d[k] !== 'string')) return J({ error: '옮길 기록을 확인해 주세요' }, 400);
        const n = this.sql.exec('SELECT COUNT(*) AS n FROM move WHERE ip = ?', ip.slice(0, 64)).toArray()[0].n | 0;
        if (n >= MOVE_IP_MAX) return J({ error: '잠시 뒤에 다시 해 주세요' }, 429);
        const code = randHex(16);
        this.sql.exec('INSERT INTO move(code, d, exp, ip) VALUES (?, ?, ?, ?)', code, JSON.stringify(d), now + MOVE_TTL, ip.slice(0, 64));
        return J({ ok: true, code });
      }
      const code = String(body.code ?? '');
      if (!/^[0-9a-f]{32}$/.test(code)) return J({ error: '이사 번호가 올바르지 않아요' }, 400);
      const r = this.sql.exec('SELECT d FROM move WHERE code = ?', code).toArray()[0];
      if (!r) return J({ error: '옮길 기록을 찾지 못했어요 (시간이 지났거나 이미 옮겼어요)' }, 404);
      this.sql.exec('DELETE FROM move WHERE code = ?', code);
      return J({ ok: true, d: JSON.parse(r.d) });
    }
    if (op === 'hof-list') {
      return J({ ok: true, list: this.hofCached(now), top: this.topCached(now), lg: this.legendNow(now) });
    }
    if (op === 'hof-legend') {
      const id = String(body.id || '');
      if (!LEGEND_IDS.has(id)) return J({ error: '★7 생물이 아니에요' }, 400);
      const sz = Math.round(Number(body.s) * 10) / 10;
      if (!Number.isFinite(sz) || sz <= 0 || sz > SPECIES_MAX[id] + 0.05) return J({ error: '크기가 이상해요' }, 400);
      const ipKey = ip.slice(0, 64);
      const nm = this.nameOf(body) || '익명의 낚시꾼', rec = this.isRecord(id, sz, nm, now) ? 1 : 0;
      // 새 ★7이 오면 이전 무지개를 새 무지개(3분)로 바꿔요.
      // 장난 방지: 같은 사람(같은 곳+같은 이름)은 1분 안에 다시 못 띄우고, 같은 곳(IP)은 5분에 5번까지만 (통신사 공용 IP를 여러 명이 함께 써도 막히지 않게)
      // 같은 물고기(이름·종류·크기)를 두 번 보내면 무시해요 · 최장 기록이면 기록 알림만
      const cur = this._lg && this._lg.until > now ? this._lg : null;
      const skip = () => J({ ok: true, lg: this.legendNow(now), skipped: true, note: rec ? { k: 'rec', id, s: sz, n: nm, ts: now, rec: 1 } : null });
      if (cur && cur.n === nm && cur.id === id && cur.s === sz) return skip();
      const ipK = 'lgip:' + ipKey, meK = ipKey + '|' + nm;
      let hist = this.lgByIp.get(ipKey) || (await this.ctx.storage.get(ipK)) || [];
      if (!Array.isArray(hist)) hist = [Number(hist) || 0];
      hist = hist.filter(t => now - t < 5 * 60 * 1000);
      const meLast = this.lgByIp.get(meK) || 0;
      if (now - meLast < 60 * 1000 || hist.length >= 5) return skip();
      hist.push(now); this.lgByIp.set(ipKey, hist); this.lgByIp.set(meK, now); await this.ctx.storage.put(ipK, hist);
      const lg = { n: nm, id, s: sz, ts: now, until: now + LEGEND_MS, rec };
      this._lg = lg; await this.ctx.storage.put('legend', lg);
      return J({ ok: true, lg: this.legendNow(now), fan: lg });
    }
    if (op === 'hof-rare') {
      const id = String(body.id || '');
      if (!RARE_IDS.has(id)) return J({ error: '희귀종이 아니에요' }, 400);
      const sz = Math.round(Number(body.s) * 10) / 10;
      if (!Number.isFinite(sz) || sz <= 0 || sz > SPECIES_MAX[id] + 0.05) return J({ error: '크기가 이상해요' }, 400);
      const ipKey = ip.slice(0, 64), k = 'rrip:' + ipKey;
      const nm = this.nameOf(body) || '익명의 낚시꾼', rec = this.isRecord(id, sz, nm, now) ? 1 : 0;
      const last = this.lgByIp.get(k) || 0;
      if (now - last < 20 * 1000) return J({ ok: true, skipped: true, note: rec ? { k: 'rec', id, s: sz, n: nm, ts: now, rec: 1 } : null });
      this.lgByIp.set(k, now);
      const fan = { n: nm, id, s: sz, ts: now, rec };
      return J({ ok: true, fan });
    }
    if (op === 'hof-submit') {
      const id = String(body.id || '');
      const mx = SPECIES_MAX[id];
      if (!mx) return J({ error: '알 수 없는 생물이에요' }, 400);
      const sz = Math.round(Number(body.s) * 10) / 10;
      if (!Number.isFinite(sz) || sz <= 0 || sz > mx + 0.05) return J({ error: '크기가 이상해요' }, 400);
      const ipKey = ip.slice(0, 64);
      const list = (this.hofByIp.get(ipKey) || []).filter(x => now - x < 60e3);
      if (list.length >= 120) return J({ error: '잠시 후 다시 시도해 주세요' }, 429);
      list.push(now); this.hofByIp.set(ipKey, list);
      const name = this.nameOf(body) || '익명의 낚시꾼';
      const row = this.sql.exec('SELECT s, n, ts FROM hof WHERE id = ?', id).toArray()[0];
      if (row && row.s >= sz) return J({ ok: true, top: false, rec: { s: row.s, n: row.n, ts: row.ts } });
      this.sql.exec('INSERT OR REPLACE INTO hof(id, s, n, ts, ip, k) VALUES (?, ?, ?, ?, ?, ?)', id, sz, name, now, ipKey, this.ownKey(body.key, body.token));
      this._hofC = null;
      // ★6 최장 기록은 채팅창에 조용히 알려요 (★7·희귀종은 잡았다는 알림에 '최장 기록 갱신'을 붙여요)
      const note = MYTH_IDS.has(id) ? { k: 'rec', id, s: sz, n: name, ts: now, rec: 1 } : null;
      return J({ ok: true, top: true, name, prev: row ? { s: row.s, n: row.n } : null, note });
    }
    if (op === 'hof-sync') {
      // 도감의 '내 최고 기록'이 명예의 전당보다 크면 다시 올려요 (전송 실패로 빠진 기록 자동 복구)
      const items = Array.isArray(body.list) ? body.list.slice(0, SPECIES_LIST.length) : [];
      const ipKey = ip.slice(0, 64);
      const lst = (this.hofByIp.get(ipKey) || []).filter(x => now - x < 60e3);
      if (lst.length >= 120) return J({ error: '잠시 후 다시 시도해 주세요' }, 429);
      lst.push(now); this.hofByIp.set(ipKey, lst);
      const name = this.nameOf(body) || '익명의 낚시꾼';
      const ok = this.ownKey(body.key, body.token);
      const won = [], recs = [];
      for (const it of items) {
        const id = String(it && it.id || ''); const mx = SPECIES_MAX[id]; if (!mx) continue;
        const sz = Math.round(Number(it.s) * 10) / 10; if (!Number.isFinite(sz) || sz <= 0 || sz > mx + 0.05) continue;
        const row = this.sql.exec('SELECT s, n, ts FROM hof WHERE id = ?', id).toArray()[0];
        if (row && row.s >= sz) { recs.push({ id, s: row.s, n: row.n, ts: row.ts }); continue; }
        this.sql.exec('INSERT OR REPLACE INTO hof(id, s, n, ts, ip, k) VALUES (?, ?, ?, ?, ?, ?)', id, sz, name, now, ipKey, ok);
        won.push({ id, s: sz, prev: row ? { s: row.s, n: row.n } : null });
      }
      if (won.length) this._hofC = null;
      return J({ ok: true, name, won, recs });
    }
    if (op === 'opt') {
      // 운영자 출입증 (12시간): 운영자 계정만 받아요
      const u = this.who(body.token); if (!u) return J({ error: '다시 로그인해 주세요' }, 401);
      if (!this.sql.exec('SELECT id FROM ops WHERE id = ?', u).toArray()[0]) return J({ ok: true, op: false });
      const e = now + 12 * 3600e3, sg = await opSign(this.env, u, e);
      if (!sg) return J({ ok: true, op: false });
      return J({ ok: true, op: true, k: { u, e, s: sg } });
    }
    if (op === 'hof-rename') {
      // 이름을 바꾸면: 내 명예의 전당 기록 · 도감왕 · 게시판의 내 글 이름을 새 이름으로
      const k = this.ownKey(body.key, body.token);
      if (!k) return J({ error: '다시 로그인해 주세요' }, 401);
      const ipKey = ip.slice(0, 64);
      const lst = (this.hofByIp.get(ipKey) || []).filter(x => now - x < 60e3);
      if (lst.length >= 120) return J({ error: '잠시 후 다시 시도해 주세요' }, 429);
      lst.push(now); this.hofByIp.set(ipKey, lst);
      const name = this.nameOf(body) || '익명의 낚시꾼';
      let hof = 0, board = 0;
      // 예전 기록(주인 표시 없음): 크기가 맞고, 예전에 쓰던 이름(계정 저장본에서 확인)이나 올린 곳(IP)이 같으면 내 기록이에요
      const toMap = a => { const m = new Map(); for (const c of (Array.isArray(a) ? a : []).slice(0, SPECIES_LIST.length)) { const id = String(c && c.id || ''); if (!SPECIES_MAX[id]) continue; const sz = Math.round(Number(c.s) * 10) / 10; if (!Number.isFinite(sz) || sz <= 0) continue; let st = m.get(id); if (!st) m.set(id, st = new Set()); st.add(sz); } return m; };
      const h = k.startsWith('a_') ? this.userHist(k.slice(2)) : null;
      for (const id of this.legacyRows(h, ipKey, toMap(body.claims), toMap(body.bests))) { this.sql.exec('UPDATE hof SET n = ?, k = ? WHERE id = ?', name, k, id); hof++; }
      hof += this.sql.exec('SELECT COUNT(*) AS c FROM hof WHERE k = ? AND n != ?', k, name).toArray()[0].c;
      this.sql.exec('UPDATE hof SET n = ? WHERE k = ?', name, k);
      this.sql.exec('UPDATE collectors SET n = ? WHERE k = ?', name, k);
      const dks = Array.isArray(body.dks) ? body.dks.filter(x => typeof x === 'string' && /^[0-9a-f]{24}$/.test(x)).slice(0, 200) : [];
      for (const dk of dks) { const r = this.sql.exec('SELECT id FROM board WHERE dk = ? AND name != ?', dk, name).toArray()[0]; if (r) { this.sql.exec('UPDATE board SET name = ? WHERE dk = ?', name, dk); board++; } }
      this._hofC = null; this._topC = null;
      return J({ ok: true, name, hof, board });
    }
    if (op === 'hof-collect') {
      // 도감왕: 도감에 등록한 생물 종류 수. 계정(a_아이디)은 로그인 토큰이 맞아야만 기록
      const k = String(body.key || '');
      if (!/^(a_[a-z0-9가-힣_]{3,12}|g_[a-z0-9]{12,20})$/.test(k)) return J({ error: '잘못된 요청' }, 400);
      if (k.startsWith('a_') && this.who(body.token) !== k.slice(2)) return J({ error: '다시 로그인해 주세요' }, 401);
      const c = Math.floor(Number(body.c));
      if (!Number.isFinite(c) || c < 1 || c > SPECIES_LIST.length) return J({ error: '잘못된 숫자' }, 400);
      const ipKey = ip.slice(0, 64);
      const lst = (this.hofByIp.get(ipKey) || []).filter(x => now - x < 60e3);
      if (lst.length >= 120) return J({ error: '잠시 후 다시 시도해 주세요' }, 429);
      lst.push(now); this.hofByIp.set(ipKey, lst);
      const name = this.nameOf(body) || '익명의 낚시꾼';
      const row = this.sql.exec('SELECT c FROM collectors WHERE k = ?', k).toArray()[0];
      if (!row) this.sql.exec('INSERT INTO collectors(k, n, c, ts, ip) VALUES (?, ?, ?, ?, ?)', k, name, c, now, ipKey);
      else if (c > row.c) this.sql.exec('UPDATE collectors SET n = ?, c = ?, ts = ?, ip = ? WHERE k = ?', name, c, now, ipKey, k);
      else this.sql.exec('UPDATE collectors SET n = ? WHERE k = ?', name, k);
      this._topC = null;
      return J({ ok: true, top: this.topCached(now) });
    }
    if (op === 'board-list') {
      const rows = this.sql.exec('SELECT id, ts, name, text FROM board ORDER BY id DESC LIMIT 100').toArray();
      const total = this.sql.exec('SELECT COUNT(*) AS n FROM board').toArray()[0].n;
      if (rows.length) {
        const rp = this.sql.exec('SELECT rid, pid, ts, name, text FROM breply WHERE pid >= ? ORDER BY rid ASC', rows[rows.length - 1].id).toArray(), by = new Map();
        for (const r of rp) { if (!by.has(r.pid)) by.set(r.pid, []); by.get(r.pid).push({ rid: r.rid, ts: r.ts, name: r.name, text: r.text }); }
        for (const p of rows) p.replies = by.get(p.id) || [];
      }
      return J({ ok: true, posts: rows, total });
    }
    if (op === 'board-reply') {
      if (!body.token || !this.isOp(body.token)) return J({ error: '댓글은 운영자만 달 수 있어요' }, 403);
      const pid = body.id | 0, text = cleanBoard(body.text);
      if (Array.from(text).length < 1) return J({ error: '댓글 내용을 적어 주세요' }, 400);
      if (!this.sql.exec('SELECT id FROM board WHERE id = ?', pid).toArray()[0]) return J({ error: '지워진 글이에요' }, 404);
      if (this.sql.exec('SELECT COUNT(*) AS n FROM breply WHERE pid = ?', pid).toArray()[0].n >= 20) return J({ error: '한 글에 댓글은 20개까지 달 수 있어요' }, 400);
      const uid = this.who(body.token), name = this.nameOf(body) || '운영자';
      this.sql.exec('INSERT INTO breply(pid, ts, name, text, uid) VALUES (?, ?, ?, ?, ?)', pid, now, name, text, uid);
      const rid = this.sql.exec('SELECT last_insert_rowid() AS id').toArray()[0].id;
      return J({ ok: true, reply: { rid, ts: now, name, text } });
    }
    if (op === 'board-rdel') {
      const rid = body.rid | 0;
      const admin = this.env.ADMIN_KEY && typeof body.admin === 'string' && sameStr(body.admin, String(this.env.ADMIN_KEY));
      if (!admin && !(body.token && this.isOp(body.token))) return J({ error: '댓글은 운영자만 지울 수 있어요' }, 403);
      this.sql.exec('DELETE FROM breply WHERE rid = ?', rid);
      return J({ ok: true });
    }
    if (op === 'board-post') {
      const text = cleanBoard(body.text);
      if (Array.from(text).length < 2) return J({ error: '두 글자 이상 적어 주세요' }, 400);
      const name = this.nameOf(body) || '익명의 낚시꾼';
      const ipKey = ip.slice(0, 64);
      const last = this.sql.exec('SELECT MAX(ts) AS t, COUNT(*) AS n FROM board WHERE ip = ? AND ts > ?', ipKey, now - 86400e3).toArray()[0];
      if (last && last.t && now - last.t < 20e3) return J({ error: '조금 천천히 남겨 주세요 (20초에 1개)' }, 429);
      if (last && last.n >= 30) return J({ error: '오늘은 글을 많이 남겼어요. 내일 다시 남겨 주세요' }, 429);
      const dk = randHex(12);
      this.sql.exec('INSERT INTO board(ts, name, text, dk, ip) VALUES (?, ?, ?, ?, ?)', now, name, text, dk, ip.slice(0, 64));
      const id = this.sql.exec('SELECT last_insert_rowid() AS id').toArray()[0].id;
      this.sql.exec('DELETE FROM board WHERE id NOT IN (SELECT id FROM board ORDER BY id DESC LIMIT ?)', BOARD_KEEP);
      this.sql.exec('DELETE FROM breply WHERE pid NOT IN (SELECT id FROM board)');
      return J({ ok: true, post: { id, ts: now, name, text }, dk });
    }
    if (op === 'board-del') {
      const id = body.id | 0;
      const row = this.sql.exec('SELECT dk FROM board WHERE id = ?', id).toArray()[0];
      if (!row) return J({ ok: true });
      const admin = this.env.ADMIN_KEY && typeof body.admin === 'string' && sameStr(body.admin, String(this.env.ADMIN_KEY));
      if (!admin && !(typeof body.dk === 'string' && sameStr(body.dk, row.dk))) return J({ error: '내가 쓴 글만 지울 수 있어요' }, 403);
      this.sql.exec('DELETE FROM board WHERE id = ?', id);
      this.sql.exec('DELETE FROM breply WHERE pid = ?', id);
      return J({ ok: true });
    }
    if (op === 'register' || op === 'login') {
      const id = String(body.id ?? '').trim().toLowerCase();
      const pw = String(body.pw ?? '');
      if (!ID_RE.test(id)) return J({ error: '아이디는 한글·영문 소문자·숫자·_ 로 3~12자예요' }, 400);
      if (pw.length < PW_MIN || pw.length > PW_MAX) return J({ error: `비밀번호는 ${PW_MIN}~${PW_MAX}자예요` }, 400);
      const row = this.sql.exec('SELECT * FROM users WHERE id = ?', id).toArray()[0];
      if (op === 'register') {
        if (row) return J({ error: '이미 있는 아이디예요. 다른 아이디를 써 주세요' }, 409);
        if (!ID_NEW_RE.test(id)) return J({ error: '아이디는 한글·영문·숫자로 3~12자예요 (특수문자는 쓸 수 없어요)' }, 400);
        // 계정 찾기 질문 · 답 (예전 화면에서 온 가입은 질문 없이 → 들어온 뒤 정하라고 물어봐요)
        const hasQa = body.q !== undefined || body.a !== undefined, q = cleanQ(body.q), qa = normA(body.a);
        if (hasQa && Array.from(q).length < Q_MIN) return J({ error: '계정 찾기 질문을 2자 이상 적어 주세요' }, 400);
        if (hasQa && !qa) return J({ error: '계정 찾기 질문의 답을 적어 주세요' }, 400);
        const hasEm = body.email !== undefined, em = cleanEmail(body.email);
        if (hasEm && !EMAIL_RE.test(em)) return J({ error: '이메일 주소를 확인해 주세요 (예: amollang@naver.com)' }, 400);
        if (hasEm && body.agree !== true) return J({ error: '이메일 주소 수집·이용에 동의해야 계정을 만들 수 있어요' }, 400);
        const list = (this.regByIp.get(ip) || []).filter(x => now - x < 3600e3);
        if (list.length >= 5) return J({ error: '같은 곳에서 계정을 너무 많이 만들었어요. 1시간 뒤에 다시 해 주세요' }, 429);
        list.push(now); this.regByIp.set(ip, list);
        const salt = randHex(16), hash = await hashPw(pw, salt), qsalt = hasQa ? randHex(16) : '', qhash = hasQa ? await hashPw(qa, qsalt) : '';
        const qenc = hasQa ? await qaEnc(this.env, rawA(body.a)) : '';
        this.sql.exec('INSERT INTO users(id, salt, hash, data, created, updated, seen, qq, qsalt, qhash, email, qenc, nmk) VALUES (?, ?, ?, NULL, ?, ?, ?, ?, ?, ?, ?, ?, ?)', id, salt, hash, now, now, now, hasQa ? q : '', qsalt, qhash, hasEm ? em : '', qenc, '');
        return J({ ok: true, id, token: this.newSession(id), data: null, hasQ: hasQa, hasMail: hasEm });
      }
      if (!row) return J({ error: '아이디 또는 비밀번호가 맞지 않아요' }, 401);
      if (row.lock_until > now) return J({ error: `비밀번호를 여러 번 틀렸어요. ${Math.ceil((row.lock_until - now) / 60000)}분 뒤에 다시 해 주세요` }, 429);
      const hash = await hashPw(pw, row.salt);
      if (!sameStr(hash, row.hash)) {
        // 🔑 질문의 답으로 스스로 받은 임시 비밀번호 → 새 비밀번호 정하기
        if ((row.texp || 0) > now && row.thash && sameStr(await hashPw(pw, row.tsalt), row.thash)) {
          this.sql.exec('UPDATE users SET fails = 0, lock_until = 0 WHERE id = ?', id);
          return J({ error: '임시 비밀번호로 로그인했어요. 새 비밀번호를 정해 주세요', needReset: true, id }, 403);
        }
        const fails = (row.fails || 0) + 1;
        this.sql.exec('UPDATE users SET fails = ?, lock_until = ? WHERE id = ?', fails >= 5 ? 0 : fails, fails >= 5 ? now + 5 * 60e3 : 0, id);
        return J({ error: '아이디 또는 비밀번호가 맞지 않아요' }, 401);
      }
      if (row.tmp_exp > 0) {
        this.sql.exec('UPDATE users SET fails = 0, lock_until = 0 WHERE id = ?', id);
        if (now > row.tmp_exp) return J({ error: `임시 비밀번호를 쓸 수 있는 기간(${TMP_PW_DAYS}일)이 지났어요. 운영자에게 다시 받아 주세요`, tmpExpired: true }, 403);
        return J({ error: '임시 비밀번호로 로그인했어요. 새 비밀번호를 정하려면 페이지를 새로고침해 주세요', needReset: true, id }, 403);
      }
      // 원래 비밀번호로 들어왔으면 스스로 받은 임시 비밀번호는 지워요
      this.sql.exec("UPDATE users SET fails = 0, lock_until = 0, seen = ?, texp = 0, tsalt = '', thash = '' WHERE id = ?", now, id);
      if (Math.random() < 0.05) this.sql.exec('DELETE FROM sessions WHERE exp < ?', now);
      let data = null; try { data = row.data ? JSON.parse(row.data) : null; } catch { data = null; }
      return J({ ok: true, id, token: this.newSession(id), data, rev: row.rev | 0, sids: (pj(row.sids) || []).map(x => x.s), dsid: dsidOut(row.dsid), hasQ: !!row.qq, hasMail: !!row.email });
    }
    if (op === 'id-req' || op === 'pw-req') return J({ error: '이메일로 아이디·비밀번호 찾기는 끝났어요. 페이지를 새로고침한 뒤 [아이디 찾기] · [비밀번호 찾기] · [계정 관련 문의]를 이용해 주세요' }, 410);
    if (op === 'q-set') {
      // 🔐 계정 찾기 정보 정하기·바꾸기 (로그인한 사람만): 질문·답 / 이메일 중 적은 것만 바꿔요 · 결과적으로 둘 다 있어야 해요
      const uid = this.who(body.token); if (!uid) return J({ error: '다시 로그인해 주세요' }, 401);
      const row = this.sql.exec('SELECT qq, email FROM users WHERE id = ?', uid).toArray()[0]; if (!row) return J({ error: '다시 로그인해 주세요' }, 401);
      const q = cleanQ(body.q), qa = normA(body.a), em = cleanEmail(body.email), setQ = !!(q || qa), setM = !!em;
      if (setQ && Array.from(q).length < Q_MIN) return J({ error: '계정 찾기 질문을 2자 이상 적어 주세요' }, 400);
      if (setQ && !qa) return J({ error: '계정 찾기 질문의 답을 적어 주세요' }, 400);
      if (setM && !EMAIL_RE.test(em)) return J({ error: '이메일 주소를 확인해 주세요 (예: amollang@naver.com)' }, 400);
      if (setM && body.agree !== true) return J({ error: '이메일 주소 수집·이용에 동의해 주세요' }, 400);
      if (!setQ && !setM) return J({ error: '바꿀 내용을 적어 주세요' }, 400);
      // 이미 정한 것은 여기서 못 바꿔요 → 도움말의 [계정 찾기 질문 보기/변경하기] · [본인확인 이메일 변경하기]
      if (setQ && row.qq) return J({ error: '계정 찾기 질문은 이미 정했어요. 바꾸려면 도움말 맨 아래 [계정 찾기 질문 보기/변경하기]를 이용해 주세요' }, 400);
      if (setM && row.email) return J({ error: '본인확인 이메일은 이미 정했어요. 바꾸려면 도움말 맨 아래 [본인확인 이메일 변경하기]를 이용해 주세요' }, 400);
      if (!setQ && !row.qq) return J({ error: '계정 찾기 질문과 답을 적어 주세요' }, 400);
      if (!setM && !row.email) return J({ error: '본인 이메일 주소를 적어 주세요' }, 400);
      if (setQ) { const qsalt = randHex(16), qhash = await hashPw(qa, qsalt), qenc = await qaEnc(this.env, rawA(body.a)); this.sql.exec('UPDATE users SET qq = ?, qsalt = ?, qhash = ?, qenc = ?, qfail = 0, qlock = 0 WHERE id = ?', q, qsalt, qhash, qenc, uid); }
      if (setM) this.sql.exec('UPDATE users SET email = ? WHERE id = ?', em, uid);
      return J({ ok: true, hasQ: true, hasMail: true });
    }
    if (op === 'name-free') {
      // 🏷️ 이 이름들을 쓸 수 있나요? (다른 계정이 쓰고 있으면 false · 내 계정 이름은 괜찮아요)
      if (!this.lim(this.nameByIp, ip.slice(0, 64), 240, 3600e3, now)) return J({ error: '잠시 후 다시 해 주세요' }, 429);
      const uid = this.who(body.token) || '', names = Array.isArray(body.names) ? body.names.slice(0, 40) : [];
      return J({ ok: true, free: names.map(n => !this.nameTaken(normNick(String(n ?? '').slice(0, 30)), uid)) });
    }
    if (op === 'acct-info') {
      const uid = this.who(body.token); if (!uid) return J({ error: '다시 로그인해 주세요' }, 401);
      const r = this.sql.exec('SELECT qq, email FROM users WHERE id = ?', uid).toArray()[0]; if (!r) return J({ error: '다시 로그인해 주세요' }, 401);
      return J({ ok: true, id: uid, hasQ: !!r.qq, hasMail: !!r.email, mailHint: mailMask(r.email) });
    }
    if (op === 'qa-view' || op === 'qa-change') {
      // 🔐 계정 찾기 질문 보기/바꾸기: 로그인한 아이디 + 비밀번호를 다시 확인해요
      const uid = this.who(body.token); if (!uid) return J({ error: '다시 로그인해 주세요' }, 401);
      const id = String(body.id ?? '').trim().toLowerCase();
      if (id !== uid) return J({ error: '지금 로그인한 아이디를 적어 주세요' }, 400);
      const row = this.sql.exec('SELECT * FROM users WHERE id = ?', uid).toArray()[0]; if (!row) return J({ error: '다시 로그인해 주세요' }, 401);
      const c = await this.pwOk(row, body.pw, now); if (!c.ok) return J({ error: c.error }, c.code);
      if (op === 'qa-change') {
        const q = cleanQ(body.q), qa = normA(body.a);
        if (Array.from(q).length < Q_MIN) return J({ error: '계정 찾기 질문을 2자 이상 적어 주세요' }, 400);
        if (!qa) return J({ error: '계정 찾기 질문의 답을 적어 주세요' }, 400);
        const qsalt = randHex(16), qhash = await hashPw(qa, qsalt), qenc = await qaEnc(this.env, rawA(body.a));
        this.sql.exec('UPDATE users SET qq = ?, qsalt = ?, qhash = ?, qenc = ?, qfail = 0, qlock = 0 WHERE id = ?', q, qsalt, qhash, qenc, uid);
        return J({ ok: true, q, a: rawA(body.a) });
      }
      const a = row.qenc ? await qaDec(this.env, row.qenc) : null;
      return J({ ok: true, q: row.qq || '', a, hasA: !!row.qhash });
    }
    if (op === 'mail-check' || op === 'mail-change') {
      // 📧 본인확인 이메일 바꾸기: 지금 이메일을 맞게 적어야 해요 (1시간에 5번까지 틀릴 수 있어요)
      const uid = this.who(body.token); if (!uid) return J({ error: '다시 로그인해 주세요' }, 401);
      const r = this.sql.exec('SELECT email FROM users WHERE id = ?', uid).toArray()[0]; if (!r) return J({ error: '다시 로그인해 주세요' }, 401);
      if (!r.email) return J({ error: '아직 본인확인 이메일을 정하지 않았어요' }, 400);
      const fl = (this.mailFail.get(uid) || []).filter(x => now - x < 3600e3);
      if (fl.length >= 5) return J({ error: '이메일을 여러 번 틀렸어요. 1시간 뒤에 다시 해 주세요' }, 429);
      if (cleanEmail(body.email) !== r.email) { fl.push(now); this.mailFail.set(uid, fl); return J({ error: `지금 이메일 주소와 맞지 않아요 (남은 기회 ${5 - fl.length}번)` }, 401); }
      if (op === 'mail-check') return J({ ok: true });
      const ne = cleanEmail(body.nemail);
      if (!EMAIL_RE.test(ne)) return J({ error: '새 이메일 주소를 확인해 주세요 (예: amollang@naver.com)' }, 400);
      if (ne === r.email) return J({ error: '지금 이메일과 같은 주소예요' }, 400);
      if (body.agree !== true) return J({ error: '이메일 주소 수집·이용에 동의해 주세요' }, 400);
      this.sql.exec('UPDATE users SET email = ? WHERE id = ?', ne, uid);
      return J({ ok: true, mailHint: mailMask(ne) });
    }
    if (op === 'q-find') {
      // 🆔 아이디 찾기 1단계: 캐릭터 이름 → 질문 (같은 이름이 여럿이면 최근 접속 순 최대 5개)
      const nk = normNick(String(body.nick ?? '').slice(0, 30));
      if (Array.from(nk).length < 1) return J({ error: '캐릭터 이름을 적어 주세요' }, 400);
      if (!this.lim(this.qByIp, 'f' + ip.slice(0, 64), 30, 3600e3, now)) return J({ error: '너무 많이 찾았어요. 1시간 뒤에 다시 해 주세요' }, 429);
      const hit = this.sql.exec("SELECT rowid AS k, json_extract(data, '$.name') AS nm, qq, seen FROM users WHERE data IS NOT NULL").toArray().filter(r => normNick(nickOfName(r.nm)) === nk);
      if (!hit.length) return J({ error: '그 이름의 캐릭터를 찾지 못했어요. 지금 쓰고 있는 캐릭터 이름을 정확히 적어 주세요' }, 404);
      const list = hit.filter(r => r.qq).sort((x, y) => (y.seen || 0) - (x.seen || 0)).slice(0, 5).map(r => ({ k: r.k, q: r.qq }));
      if (!list.length) return J({ error: '이 캐릭터는 아직 계정 찾기 질문을 정하지 않았어요. 아래 [계정 관련 문의]로 문의해 주세요', noQ: true }, 404);
      return J({ ok: true, list, more: hit.length > list.length });
    }
    if (op === 'q-id' || op === 'pw-q' || op === 'pw-tmp') {
      if (!this.lim(this.qByIp, 'a' + ip.slice(0, 64), 40, 3600e3, now)) return J({ error: '너무 많이 시도했어요. 1시간 뒤에 다시 해 주세요' }, 429);
      const nk = normNick(String(body.nick ?? '').slice(0, 30));
      let r;
      if (op === 'q-id') r = this.sql.exec("SELECT rowid AS k, id, json_extract(data, '$.name') AS nm, qq, qsalt, qhash, qfail, qlock FROM users WHERE rowid = ?", body.k | 0).toArray()[0];
      else { const id = String(body.id ?? '').trim().toLowerCase(); if (!ID_RE.test(id)) return J({ error: '아이디를 다시 확인해 주세요' }, 400); r = this.sql.exec("SELECT id, json_extract(data, '$.name') AS nm, qq, qsalt, qhash, qfail, qlock FROM users WHERE id = ?", id).toArray()[0]; }
      if (!r || !nk || normNick(nickOfName(r.nm)) !== nk) return J({ error: op === 'q-id' ? '처음부터 다시 해 주세요' : '아이디와 캐릭터 이름이 맞지 않아요. 지금 쓰고 있는 캐릭터 이름을 적어 주세요' }, 404);
      if (!r.qq) return J({ error: '이 계정은 아직 계정 찾기 질문을 정하지 않았어요. 아래 [계정 관련 문의]로 문의해 주세요', noQ: true }, 404);
      if (op === 'pw-q') return J({ ok: true, q: r.qq });
      const c = await this.qCheck(r, body.a, now); if (!c.ok) return J({ error: c.error }, c.code);
      if (op === 'q-id') return J({ ok: true, id: r.id });
      // 🔑 임시 비밀번호 (3일) — 원래 비밀번호는 그대로 둬요 (원래 비밀번호로 로그인하면 임시 비밀번호는 지워져요)
      const tmp = tmpPw(), tsalt = randHex(16), thash = await hashPw(tmp, tsalt), exp = now + TMP_PW_DAYS * 864e5;
      this.sql.exec('UPDATE users SET tsalt = ?, thash = ?, texp = ? WHERE id = ?', tsalt, thash, exp, r.id);
      return J({ ok: true, id: r.id, tmp, exp });
    }
    if (op === 'acct-ask') {
      // ✉️ 계정 관련 문의 → 운영자 메일 (답장하면 회원에게 바로 가요)
      const email = cleanEmail(body.email);
      const txt = String(body.text ?? '').replace(/[\u0000-\u0008\u000b-\u001f]/g, '').replace(/\r\n?/g, '\n').trim().slice(0, 1000);
      if (!EMAIL_RE.test(email)) return J({ error: '이메일 주소를 확인해 주세요 (예: amollang@naver.com)' }, 400);
      if (Array.from(txt).length < 5) return J({ error: '문의 내용을 5자 이상 적어 주세요' }, 400);
      if (body.agree !== true) return J({ error: '개인정보 수집·이용에 동의해야 보낼 수 있어요' }, 400);
      if (!this.lim(this.acqByIp, ip.slice(0, 64), 3, 3600e3, now)) return J({ error: '문의를 너무 많이 보냈어요. 1시간 뒤에 다시 보내 주세요' }, 429);
      this.sql.exec("DELETE FROM acq WHERE ts < ?", now - ACQ_KEEP_DAYS * 864e5);
      const rid = 'q' + now.toString(36) + randHex(3);
      const ids = this.sql.exec('SELECT id FROM users WHERE email = ? ORDER BY seen DESC LIMIT 10', email).toArray().map(r => r.id);
      this.sql.exec("INSERT INTO acq(rid, email, txt, ts, st, ids) VALUES (?, ?, ?, ?, 'wait', ?)", rid, email, txt, now, ids.join(','));
      const w = this.sql.exec("SELECT COUNT(*) AS n FROM acq WHERE st = 'wait'").toArray()[0].n, kst = new Date(now).toLocaleString('ko-KR', { timeZone: 'Asia/Seoul' });
      this.mailLater(this.notifyAdmin(`[아몰랑아일랜드] ✉️ 계정 관련 문의 · ${email}`, ['✉️ 계정 관련 문의가 왔어요.', `· 보낸 사람: ${email}`, `· 보낸 시각: ${kst}`, ids.length ? `· ✅ 이 메일로 가입한 계정: ${ids.join(', ')} (가입 때 적은 메일과 같아요)` : '· ❌ 이 메일로 가입한 계정이 없어요 (본인 확인을 꼼꼼히 해 주세요)', `· 답을 기다리는 문의: ${w}건`, '', '──── 문의 내용 ────', ...txt.split('\n'), '────────────', '', '💌 이 메일에서 [답장]을 누르면 회원에게 바로 보내져요.'], origin, false, email));
      return J({ ok: true });
    }
    if (op === 'pw-reset') {
      const id = String(body.id ?? '').trim().toLowerCase();
      const pw = String(body.pw ?? ''), npw = String(body.npw ?? '');
      if (!ID_RE.test(id)) return J({ error: '아이디는 한글·영문 소문자·숫자로 3~12자예요' }, 400);
      if (npw.length < PW_MIN || npw.length > PW_MAX) return J({ error: `새 비밀번호는 ${PW_MIN}~${PW_MAX}자예요` }, 400);
      const row = this.sql.exec('SELECT * FROM users WHERE id = ?', id).toArray()[0];
      if (!row) return J({ error: '아이디 또는 임시 비밀번호가 맞지 않아요' }, 401);
      if (row.lock_until > now) return J({ error: `비밀번호를 여러 번 틀렸어요. ${Math.ceil((row.lock_until - now) / 60000)}분 뒤에 다시 해 주세요` }, 429);
      const selfTmp = (row.texp || 0) > now && !!row.thash && sameStr(await hashPw(pw, row.tsalt), row.thash);
      if (!selfTmp) {
        if (!(row.tmp_exp > 0)) return J({ error: '아이디 또는 임시 비밀번호가 맞지 않아요 (임시 비밀번호는 [비밀번호 찾기]에서 받을 수 있어요)' }, 400);
        if (now > row.tmp_exp) return J({ error: `임시 비밀번호를 쓸 수 있는 기간(${TMP_PW_DAYS}일)이 지났어요. [비밀번호 찾기]에서 다시 받아 주세요` }, 403);
        if (!sameStr(await hashPw(pw, row.salt), row.hash)) {
          const fails = (row.fails || 0) + 1;
          this.sql.exec('UPDATE users SET fails = ?, lock_until = ? WHERE id = ?', fails >= 5 ? 0 : fails, fails >= 5 ? now + 5 * 60e3 : 0, id);
          return J({ error: '아이디 또는 임시 비밀번호가 맞지 않아요' }, 401);
        }
      }
      if (npw === pw) return J({ error: '임시 비밀번호와 다른 새 비밀번호를 정해 주세요' }, 400);
      const salt = randHex(16), hash = await hashPw(npw, salt);
      this.sql.exec("UPDATE users SET salt = ?, hash = ?, tmp_exp = 0, texp = 0, tsalt = '', thash = '', fails = 0, lock_until = 0 WHERE id = ?", salt, hash, id);
      this.sql.exec('DELETE FROM sessions WHERE id = ?', id);
      return J({ ok: true, id });
    }
    if (op === 'admin-gift' || op === 'admin-gifts') {
      const ipKey = ip.slice(0, 64);
      const fails = (this.adminFail.get(ipKey) || []).filter(x => now - x < 3600e3);
      if (fails.length >= 10) return J({ error: '관리자 키를 너무 많이 틀렸어요. 1시간 뒤에 다시 해 주세요' }, 429);
      const okKey = this.env.ADMIN_KEY && typeof body.admin === 'string' && sameStr(body.admin, String(this.env.ADMIN_KEY));
      if (!okKey) { fails.push(now); this.adminFail.set(ipKey, fails); return J({ error: this.env.ADMIN_KEY ? '관리자 키가 맞지 않아요' : '서버에 ADMIN_KEY가 설정되어 있지 않아요' }, 403); }
      if (op === 'admin-gifts') {
        const list = this.sql.exec('SELECT gid, ts, target, n, items, msg FROM gifts ORDER BY ts DESC LIMIT 100').toArray().map(r => ({ gid: r.gid, ts: r.ts, target: r.target, n: r.n, it: pj(r.items), msg: r.msg }));
        return J({ ok: true, list });
      }
      const gift = cleanGift(body); if (!gift) return J({ error: '보낼 보상이나 메시지를 넣어 주세요' }, 400);
      const gid = 'g' + now.toString(36) + Math.random().toString(36).slice(2, 7);
      const all = body.all === true;
      const uid = String(body.id ?? '').trim().toLowerCase();
      const rows = all ? this.sql.exec('SELECT id, data, rev FROM users WHERE data IS NOT NULL').toArray()
                       : this.sql.exec('SELECT id, data, rev FROM users WHERE id = ?', uid).toArray();
      if (!all && !rows.length) return J({ error: '없는 아이디예요' }, 404);
      let n = 0, skip = 0;
      for (const row of rows) {
        const d = pj(row.data); if (!d || d.v !== 2) { skip++; continue; }
        applyGift(d, gift, now, gid);
        if (!all) this.bak(row.id, row.data, now, 'before-restore', true);
        // 저장 번호를 올려서, 게임을 켜 둔 화면도 다음 저장 때 서버 기록(선물 포함)과 합쳐요
        this.sql.exec('UPDATE users SET data = ?, updated = ?, rev = ? WHERE id = ?', JSON.stringify(d), now, (row.rev | 0) + 1, row.id);
        n++;
      }
      if (!all && !n) return J({ error: '아직 게임 기록이 없는 아이디예요 (한 번 접속해서 저장된 뒤에 보낼 수 있어요)' }, 400);
      this.sql.exec('INSERT INTO gifts(gid, ts, target, n, items, msg) VALUES (?, ?, ?, ?, ?, ?)', gid, now, all ? '*' : uid, n, JSON.stringify(gift.it), gift.msg);
      return J({ ok: true, gid, n, skip, it: gift.it });
    }
    if (op.startsWith('admin-')) {
      const ipKey = ip.slice(0, 64);
      const fails = (this.adminFail.get(ipKey) || []).filter(x => now - x < 3600e3);
      if (fails.length >= 10) return J({ error: '관리자 키를 너무 많이 틀렸어요. 1시간 뒤에 다시 해 주세요' }, 429);
      const okKey = this.env.ADMIN_KEY && typeof body.admin === 'string' && sameStr(body.admin, String(this.env.ADMIN_KEY));
      if (!okKey) { fails.push(now); this.adminFail.set(ipKey, fails); return J({ error: this.env.ADMIN_KEY ? '관리자 키가 맞지 않아요' : '서버에 ADMIN_KEY가 설정되어 있지 않아요' }, 403); }
      if (op === 'admin-notify') {
        const on = !!(this.env.RESEND_API_KEY && this.env.NOTIFY_EMAIL);
        const em = String(this.env.NOTIFY_EMAIL || ''), at = em.indexOf('@'), masked = at > 1 ? em[0] + '*'.repeat(Math.max(1, at - 2)) + em[at - 1] + em.slice(at) : (em ? '***' : '');
        if (body.test !== true) return J({ ok: true, on, to: masked });
        const r = await this.notifyAdmin('[아몰랑아일랜드] 📧 알림 메일 테스트', ['📧 알림 메일 테스트예요.', '이 메일이 보이면 계정 관련 문의가 올 때 메일로 알려 드려요.', `· 보낸 시각: ${new Date(now).toLocaleString('ko-KR', { timeZone: 'Asia/Seoul' })}`], origin, true);
        return r.ok ? J({ ok: true, on, to: masked, sent: true }) : J({ error: r.why }, 400);
      }
      if (op === 'admin-acqs') {
        this.sql.exec("DELETE FROM acq WHERE ts < ?", now - ACQ_KEEP_DAYS * 864e5);
        const list = this.sql.exec('SELECT rid, email, txt, ts, st, dts, ids FROM acq ORDER BY ts DESC LIMIT 200').toArray().map(r => ({ rid: r.rid, email: r.st === 'wait' ? r.email || '' : '', txt: r.txt || '', ts: r.ts, st: r.st, dts: r.dts || 0, ids: r.st === 'wait' && r.ids ? String(r.ids).split(',').filter(Boolean) : [] }));
        const oldN = this.sql.exec("SELECT (SELECT COUNT(*) FROM idreq WHERE st = 'wait') AS i, (SELECT COUNT(*) FROM pwreq WHERE st = 'wait') AS p").toArray()[0];
        return J({ ok: true, list, wait: list.filter(x => x.st === 'wait').length, old: { id: oldN.i | 0, pw: oldN.p | 0 } });
      }
      if (op === 'admin-acq-done') {
        const rid = String(body.rid ?? '');
        if (!this.sql.exec('SELECT rid FROM acq WHERE rid = ?', rid).toArray()[0]) return J({ error: '이미 지웠거나 없는 문의예요' }, 404);
        if (body.st === 'del') this.sql.exec('DELETE FROM acq WHERE rid = ?', rid);
        else this.sql.exec("UPDATE acq SET st = 'done', dts = ?, email = '' WHERE rid = ?", now, rid);
        return J({ ok: true });
      }
      if (op === 'admin-qainfo') {
        const id = String(body.id ?? '').trim().toLowerCase();
        if (!ID_RE.test(id)) return J({ error: '아이디는 한글·영문 소문자·숫자·_ 로 3~12자예요' }, 400);
        const r = this.sql.exec("SELECT id, json_extract(data, '$.name') AS nm, created, seen, qq, qhash, qenc, qfail, qlock, email FROM users WHERE id = ?", id).toArray()[0];
        if (!r) return J({ error: '없는 아이디예요' }, 404);
        const hasQ = !!(r.qq && r.qhash);
        const a = hasQ && r.qenc ? await qaDec(this.env, r.qenc) : null;
        return J({ ok: true, id: r.id, nick: nickOfName(r.nm), created: r.created || 0, seen: r.seen || 0, q: hasQ ? r.qq : '', a: typeof a === 'string' && a ? a : '', aOk: typeof a === 'string' && !!a, email: r.email || '', lock: (r.qlock || 0) > now ? r.qlock : 0, fail: r.qfail | 0 });
      }
      if (op === 'admin-nickfind') {
        const q = normNick(String(body.nick ?? '').slice(0, 30));
        if (!q) return J({ error: '캐릭터 이름을 적어 주세요' }, 400);
        const users = this.sql.exec("SELECT id, json_extract(data, '$.name') AS nm, json_extract(data, '$.book') AS bk, json_extract(data, '$.gs.money') AS mo, created, seen, qq, email FROM users WHERE data IS NOT NULL").toArray().map(r => {
          const nick = nickOfName(r.nm); let book = 0; const b = pj(r.bk); if (b && typeof b === 'object') for (const [k, v] of Object.entries(b)) if (v && SPECIES.has(k)) book++;
          return { id: r.id, nick, n: normNick(nick), book, money: Math.floor(+r.mo || 0), created: r.created || 0, seen: r.seen || 0, q: r.qq || '', email: r.email || '' };
        }).filter(u => u.n);
        const exact = users.filter(u => u.n === q).map(({ n, ...u }) => u), near = q.length >= 2 ? users.filter(u => u.n !== q && (u.n.includes(q) || q.includes(u.n))).slice(0, 10).map(({ n, ...u }) => u) : [];
        return J({ ok: true, exact, near, bookTotal: SPECIES.size });
      }
      if (op === 'admin-idreqs') {
        this.sql.exec("DELETE FROM idreq WHERE (st = 'wait' AND ts < ?) OR (st != 'wait' AND dts < ?)", now - PWREQ_KEEP_DAYS * 864e5, now - PWREQ_LOG_DAYS * 864e5);
        const reqs = this.sql.exec('SELECT rid, nick, phone, email, ts, st, dts FROM idreq ORDER BY ts DESC LIMIT 200').toArray();
        const waits = reqs.filter(r => r.st === 'wait');
        // 기다리는 요청이 있을 때만 회원들의 지금 캐릭터 이름을 훑어 후보를 찾아요 (띄어쓰기·대소문자 무시)
        const norm = t => String(t || '').replace(/\s+/g, '').toLowerCase();
        let users = [];
        if (waits.length) users = this.sql.exec("SELECT id, json_extract(data, '$.name') AS nm, json_extract(data, '$.book') AS bk, json_extract(data, '$.gs.money') AS mo, json_extract(data, '$.gs.rods') AS rods, json_extract(data, '$.gs.rod') AS rod, created, seen FROM users WHERE data IS NOT NULL").toArray().map(r => {
          const o = pj(r.nm); const nick = o && typeof o === 'object' ? (nameStr(o) || (typeof o.nk === 'string' ? cleanNickOp(o.nk) || '' : '')) : '';
          let book = 0; const b = pj(r.bk); if (b && typeof b === 'object') for (const [k, v] of Object.entries(b)) if (v && SPECIES.has(k)) book++;
          const rs = (pj(r.rods) || []).map(x => x | 0); return { id: r.id, nick, n: norm(nick), book, money: Math.floor(+r.mo || 0), rod: Math.max(1, r.rod | 0, ...rs), created: r.created || 0, seen: r.seen || 0 };
        }).filter(u => u.n);
        const list = reqs.map(r => {
          const o = { rid: r.rid, nick: r.nick, ts: r.ts, st: r.st, dts: r.dts || 0, email: r.st === 'wait' ? r.email || '' : '', phone: r.st === 'wait' && r.phone ? phoneFmt(r.phone) : '', sms: r.st === 'wait' ? r.phone || '' : '' };
          if (r.st === 'wait') { const q = norm(r.nick); o.exact = users.filter(u => u.n === q).map(({ n, ...u }) => u); o.near = q.length >= 2 ? users.filter(u => u.n !== q && (u.n.includes(q) || q.includes(u.n))).slice(0, 8).map(({ n, ...u }) => u) : []; }
          return o;
        });
        return J({ ok: true, list, bookTotal: SPECIES.size, wait: waits.length });
      }
      if (op === 'admin-idreq-done') {
        const rid = String(body.rid ?? ''), st = body.st === 'dismiss' ? 'dismiss' : 'done';
        const r = this.sql.exec("SELECT rid FROM idreq WHERE rid = ? AND st = 'wait'", rid).toArray()[0];
        if (!r) return J({ error: '이미 처리했거나 없는 요청이에요' }, 404);
        this.sql.exec("UPDATE idreq SET st = ?, dts = ?, phone = '', email = '' WHERE rid = ?", st, now, rid);
        return J({ ok: true });
      }
      if (op === 'admin-pwreqs') {
        this.sql.exec("DELETE FROM pwreq WHERE (st = 'wait' AND ts < ?) OR (st != 'wait' AND dts < ?)", now - PWREQ_KEEP_DAYS * 864e5, now - PWREQ_LOG_DAYS * 864e5);
        const rows = this.sql.exec('SELECT p.rid, p.id, p.phone, p.email, p.memo, p.ts, p.st, p.dts, u.data, u.created, u.seen, u.tmp_exp FROM pwreq p LEFT JOIN users u ON u.id = p.id ORDER BY p.ts DESC LIMIT 200').toArray();
        const list = rows.map(r => {
          const d = pj(r.data), sm = saveSum(d), o = d && d.name;
          const nick = o && typeof o === 'object' ? (nameStr(o) || (typeof o.nk === 'string' ? cleanNickOp(o.nk) || '' : '')) : '';
          let book = 0; if (d && d.book && typeof d.book === 'object') for (const [k, v] of Object.entries(d.book)) if (v && SPECIES.has(k)) book++;
          return { rid: r.rid, id: r.id, email: r.st === 'wait' ? r.email || '' : '', phone: r.st === 'wait' && r.phone ? phoneFmt(r.phone) : '', sms: r.st === 'wait' ? r.phone || '' : '', memo: r.st === 'wait' ? r.memo || '' : '', ts: r.ts, st: r.st, dts: r.dts || 0,
            nick, created: r.created || 0, seen: r.seen || 0, book, rod: sm ? Math.max(0, ...sm.gear.rods, sm.gear.rod) : 0, money: sm ? Math.floor(sm.money) : 0, tmp: (r.tmp_exp || 0) > now ? r.tmp_exp : 0 };
        });
        return J({ ok: true, list, bookTotal: SPECIES.size, wait: list.filter(x => x.st === 'wait').length });
      }
      if (op === 'admin-pwreq-done') {
        const rid = String(body.rid ?? ''), st = body.st === 'dismiss' ? 'dismiss' : 'done';
        const r = this.sql.exec("SELECT rid FROM pwreq WHERE rid = ? AND st = 'wait'", rid).toArray()[0];
        if (!r) return J({ error: '이미 처리했거나 없는 요청이에요' }, 404);
        this.sql.exec("UPDATE pwreq SET st = ?, dts = ?, phone = '', email = '', memo = '' WHERE rid = ?", st, now, rid);
        return J({ ok: true });
      }
      if (op === 'admin-tmppw') {
        const id = String(body.id ?? '').trim().toLowerCase();
        if (!ID_RE.test(id)) return J({ error: '아이디는 한글·영문 소문자·숫자·_ 로 3~12자예요' }, 400);
        const row = this.sql.exec("SELECT id, json_extract(data, '$.name') AS nm, created, seen FROM users WHERE id = ?", id).toArray()[0];
        if (!row) return J({ error: '없는 아이디예요' }, 404);
        const tmp = tmpPw(), salt = randHex(16), hash = await hashPw(tmp, salt), exp = now + TMP_PW_DAYS * 864e5;
        this.sql.exec("UPDATE users SET salt = ?, hash = ?, tmp_exp = ?, texp = 0, tsalt = '', thash = '', fails = 0, lock_until = 0 WHERE id = ?", salt, hash, exp, id);
        this.sql.exec('DELETE FROM sessions WHERE id = ?', id);
        const o = pj(row.nm); const nick = o && typeof o === 'object' ? (nameStr(o) || (typeof o.nk === 'string' ? cleanNickOp(o.nk) || '' : '')) : '';
        return J({ ok: true, id, nick, created: row.created || 0, seen: row.seen || 0, tmp, exp });
      }
      if (op === 'admin-users') {
        // 저장 기록의 name은 {nk(직접 정한 닉네임), a·b(랜덤 이름 번호)} 묶음이라, 게임 화면과 같은 규칙으로 실제 닉네임 글자로 바꿔요
        // 도감: 게임 도감 화면과 같은 기준(전체 생물 목록 중 기록이 있는 종류 수)
        const bookOfRow = (t) => { const o = pj(t); if (!o || typeof o !== 'object') return 0; let n = 0; for (const [id, v] of Object.entries(o)) if (v && SPECIES.has(id)) n++; return n; };
        const nickOfRow = (t) => { const o = pj(t); if (!o || typeof o !== 'object') return ''; return nameStr(o) || (typeof o.nk === 'string' ? cleanNickOp(o.nk) || '' : ''); };
        // 가입 순서대로 · 닉네임은 저장된 기록의 이름 · 마지막 접속은 seen (예전 계정은 마지막 정기 저장본·로그인 시각으로 추정)
        const rows = this.sql.exec("SELECT id, created, seen, updated, json_extract(data, '$.name') AS nm, json_extract(data, '$.book') AS bk FROM users ORDER BY created ASC, id ASC").toArray();
        const bk = new Map(this.sql.exec("SELECT id, MAX(ts) AS t FROM baks WHERE why IN ('save','drop','legacy') GROUP BY id").toArray().map(r => [r.id, r.t]));
        const ss = new Map(this.sql.exec('SELECT id, MAX(exp) AS e FROM sessions GROUP BY id').toArray().map(r => [r.id, r.e - SESSION_DAYS * 864e5]));
        const list = rows.map((r, i) => { const est = !(r.seen > 0); return { no: i + 1, id: r.id, nick: nickOfRow(r.nm), book: bookOfRow(r.bk), created: r.created, seen: est ? Math.max(bk.get(r.id) || 0, ss.get(r.id) || 0, r.created || 0) : r.seen, est }; });
        return J({ ok: true, total: list.length, bookTotal: SPECIES.size, list });
      }
      if (op === 'admin-opls') {
        return J({ ok: true, list: this.sql.exec('SELECT id, ts FROM ops ORDER BY ts').toArray() });
      }
      if (op === 'admin-opadd' || op === 'admin-opdel') {
        const oid = String(body.opid || '').trim().toLowerCase();
        if (op === 'admin-opadd') {
          if (!this.sql.exec('SELECT id FROM users WHERE id = ?', oid).toArray()[0]) return J({ error: '없는 아이디예요' }, 404);
          this.sql.exec('INSERT OR REPLACE INTO ops(id, ts) VALUES (?, ?)', oid, now);
        } else this.sql.exec('DELETE FROM ops WHERE id = ?', oid);
        return J({ ok: true, list: this.sql.exec('SELECT id, ts FROM ops ORDER BY ts').toArray() });
      }
      if (op === 'admin-hofls') {
        const list = this.sql.exec('SELECT id, s, n, ts, k FROM hof').toArray().map(r => ({ id: r.id, s: r.s, n: r.n, ts: r.ts, own: r.k ? (r.k.startsWith('a_') ? r.k.slice(2) : '기기(손님)') : '' }));
        return J({ ok: true, list });
      }
      if (op === 'admin-hofset') {
        const sid = String(body.sid || ''); if (!SPECIES_MAX[sid]) return J({ error: '알 수 없는 생물이에요' }, 400);
        const nm = cleanNick(String(body.name || '')); if (!nm) return J({ error: '이름은 한글·영문·숫자 2~10자예요' }, 400);
        const r = this.sql.exec('SELECT id FROM hof WHERE id = ?', sid).toArray()[0]; if (!r) return J({ error: '그 생물은 아직 기록이 없어요' }, 404);
        const own = String(body.own || '').trim().toLowerCase();
        if (own && !this.sql.exec('SELECT id FROM users WHERE id = ?', own).toArray()[0]) return J({ error: '없는 아이디예요 (주인 아이디)' }, 404);
        if (own) this.sql.exec('UPDATE hof SET n = ?, k = ? WHERE id = ?', nm, 'a_' + own, sid); else this.sql.exec('UPDATE hof SET n = ? WHERE id = ?', nm, sid);
        this._hofC = null;
        return J({ ok: true });
      }
      if (op === 'admin-hoffix') {
        // 모든 계정을 차례로 살펴, 주인 표시가 없는 예전 기록 중 확실한 것만 지금 이름으로 바꿔요 (한 번에 25개 계정씩)
        const after = String(body.after || '');
        const users = this.sql.exec('SELECT id FROM users WHERE id > ? ORDER BY id LIMIT 25', after).toArray().map(r => r.id);
        let fixed = 0, named = 0; const done = [];
        for (const uid2 of users) {
          const h = this.userHist(uid2); if (!h.cur) continue;
          const k2 = 'a_' + uid2;
          for (const id of this.legacyRows(h, '', null, null)) { this.sql.exec('UPDATE hof SET n = ?, k = ? WHERE id = ?', h.cur, k2, id); fixed++; done.push({ id, n: h.cur }); }
          // 이미 주인 표시가 있는 기록·도감왕은 지금 이름으로
          named += this.sql.exec('SELECT COUNT(*) AS c FROM hof WHERE k = ? AND n != ?', k2, h.cur).toArray()[0].c;
          this.sql.exec('UPDATE hof SET n = ? WHERE k = ?', h.cur, k2);
          this.sql.exec('UPDATE collectors SET n = ? WHERE k = ?', h.cur, k2);
        }
        if (fixed || named) { this._hofC = null; this._topC = null; }
        const total = this.sql.exec('SELECT COUNT(*) AS c FROM users').toArray()[0].c;
        const left = this.sql.exec("SELECT COUNT(*) AS c FROM hof WHERE k IS NULL OR k = ''").toArray()[0].c;
        return J({ ok: true, next: users.length === 25 ? users[users.length - 1] : '', seen: users.length, total, fixed: fixed + named, done, left });
      }
      const uid = String(body.id ?? '').trim().toLowerCase();
      const row = this.sql.exec('SELECT id, data, rev, created, updated FROM users WHERE id = ?', uid).toArray()[0];
      if (!row) return J({ error: '없는 아이디예요' }, 404);
      if (op === 'admin-user') {
        const baks = this.sql.exec('SELECT ts, why, data FROM baks WHERE id = ? ORDER BY ts DESC', uid).toArray().map(b => ({ ts: b.ts, why: b.why, sum: saveSum(pj(b.data)) }));
        return J({ ok: true, id: uid, rev: row.rev | 0, created: row.created, updated: row.updated, sum: saveSum(pj(row.data)), baks });
      }
      if (op === 'admin-bak') {
        const ts = Number(body.ts);
        if (ts === 0) return J({ ok: true, data: pj(row.data) });
        const b = this.sql.exec('SELECT data FROM baks WHERE id = ? AND ts = ?', uid, ts).toArray()[0];
        return b ? J({ ok: true, data: pj(b.data) }) : J({ error: '그 저장본이 없어요' }, 404);
      }
      if (op === 'admin-restore') {
        const ts = Number(body.ts);
        const b = this.sql.exec('SELECT data FROM baks WHERE id = ? AND ts = ?', uid, ts).toArray()[0];
        if (!b) return J({ error: '그 저장본이 없어요' }, 404);
        const old = pj(b.data); if (!old) return J({ error: '저장본이 깨져 있어요' }, 500);
        const cur = pj(row.data) || {};
        // merge: 저장본의 물고기·도감·장비를 지금 기록에 더해요 / replace: 그 저장본 상태로 정확히 되돌려요(도감만 지금 것과 합침)
        let d;
        if (body.mode === 'replace') { d = old; d.book = bookUnion(cur.book, old.book); keepOwned(cur, d); }
        else d = legacyMerge(old, cur);
        d.at = now;
        this.bak(uid, row.data, now + 1, 'before-restore', true);
        const rev = (row.rev | 0) + 1;
        this.sql.exec('UPDATE users SET data = ?, updated = ?, rev = ?, sids = ? WHERE id = ?', JSON.stringify(d), now, rev, JSON.stringify([{ s: 'R' + now, r: rev }]), uid);
        return J({ ok: true, rev, sum: saveSum(d) });
      }
      if (op === 'admin-gear') {
        const d = pj(row.data); if (!d) return J({ error: '기록이 없어요' }, 404);
        const before = ownedSum(d);
        const baks = this.sql.exec('SELECT ts, data FROM baks WHERE id = ? ORDER BY ts DESC', uid).toArray();
        let lastFloat = 0, lastReel = 0;
        for (const b of baks) { const o = pj(b.data); if (!o) continue; keepOwned(o, d); const og = o.gs || {}; if (!lastFloat && (og.float | 0)) lastFloat = og.float | 0; if (!lastReel && (og.reel | 0)) lastReel = og.reel | 0; }
        const g = d.gs = d.gs || {};
        if (!(g.float | 0) && lastFloat && (g.floats || []).includes(lastFloat)) g.float = lastFloat;
        if (!(g.reel | 0) && lastReel && (g.reels || []).includes(lastReel)) g.reel = lastReel;
        d.at = now;
        this.bak(uid, row.data, now, 'before-restore', true);
        const rev = (row.rev | 0) + 1;
        this.sql.exec('UPDATE users SET data = ?, updated = ?, rev = ?, sids = ? WHERE id = ?', JSON.stringify(d), now, rev, JSON.stringify([{ s: 'G' + now, r: rev }]), uid);
        return J({ ok: true, rev, before, after: ownedSum(d), baks: baks.length });
      }
      if (op === 'admin-edit') {
        // 가방·수조에서 고른 물고기를 지워요 (잘못 들어온 물고기 정리용). 지우기 직전 상태는 저장본으로 남아요
        const d = pj(row.data); if (!d) return J({ error: '기록이 없어요' }, 404);
        const rm = body.remove || {};
        const rt = new Set(Array.isArray(rm.tank) ? rm.tank.map(String) : []), rb = new Set(Array.isArray(rm.bag) ? rm.bag.map(String) : []);
        if (!rt.size && !rb.size) return J({ error: '지울 물고기를 골라 주세요' }, 400);
        const bt = normItems(d.tank).length, bb = normItems((d.gs || {}).bag).length;
        d.tank = normItems(d.tank).filter(o => !rt.has(ikey(o)));
        d.gs = Object.assign({}, d.gs || {}); d.gs.bag = normItems(d.gs.bag).filter(o => !rb.has(ikey(o)));
        d.at = now;
        this.bak(uid, row.data, now, 'before-restore', true);
        const rev = (row.rev | 0) + 1;
        this.sql.exec('UPDATE users SET data = ?, updated = ?, rev = ?, sids = ? WHERE id = ?', JSON.stringify(d), now, rev, JSON.stringify([{ s: 'E' + now, r: rev }]), uid);
        return J({ ok: true, rev, removed: { tank: bt - d.tank.length, bag: bb - d.gs.bag.length }, sum: saveSum(d) });
      }
      return J({ error: 'not found' }, 404);
    }
    const id = this.who(body.token);
    if (!id) return J({ error: '다시 로그인해 주세요' }, 401);
    if (op === 'load') {
      this.sql.exec('UPDATE users SET seen = ? WHERE id = ?', now, id);
      const row = this.sql.exec('SELECT data, rev, sids, dsid, qq, email FROM users WHERE id = ?', id).toArray()[0];
      const rev = row ? row.rev | 0 : 0, hasQ = !!(row && row.qq), hasMail = !!(row && row.email);
      if (Number.isInteger(body.have) && body.have === rev) return J({ ok: true, id, same: true, rev, hasQ, hasMail });
      return J({ ok: true, id, data: row ? pj(row.data) : null, rev, sids: (pj(row && row.sids) || []).map(x => x.s), dsid: dsidOut(row && row.dsid), hasQ, hasMail });
    }
    if (op === 'save') {
      let d = body.data;
      if (!d || typeof d !== 'object' || Array.isArray(d)) return J({ error: '잘못된 데이터' }, 400);
      const row = this.sql.exec('SELECT data, rev, sids, dsid FROM users WHERE id = ?', id).toArray()[0];
      if (!row) return J({ error: '다시 로그인해 주세요' }, 401);
      const rev = row.rev | 0, sids = pj(row.sids) || [], old = pj(row.data);
      const conflict = () => J({ conflict: true, rev, data: old, sids: sids.map(x => x.s), dsid: dsidOut(row.dsid) }, 409);
      const tab = typeof body.tab === 'string' && /^[a-z0-9]{6,16}$/.test(body.tab) ? body.tab : '';
      const sid = typeof body.sid === 'string' && /^[a-z0-9]{8,32}$/.test(body.sid) ? body.sid : '';
      if (sid) { const hit = sids.find(x => x.s === sid); if (hit) return hit.r === rev ? J({ ok: true, at: now, rev, dup: true }) : conflict(); }
      if (typeof body.cv === 'string' && body.cv < MIN_CV) return J({ error: '새 버전이 나왔어요. 새로고침하면 저장돼요 (기록은 이 기기에 보관 중)', reload: true }, 426);
      let why = 'save';
      if (Number.isInteger(body.base)) {
        // 내가 마지막으로 받은 기록(base) 뒤에 다른 기기·창이 저장했다면 덮어쓰지 않고 돌려보내요 → 화면에서 합친 뒤 다시 저장
        if (body.base !== rev) return conflict();
      } else if (old) { d = legacyAddNew(old, d, now); why = 'legacy'; }
      if (old) { d.book = bookUnion(old.book, d.book); keepOwned(old, d); } // 도감·산 물건은 절대 줄어들지 않게
      // 🏷️ 다른 계정이 쓰는 이름으로 바꾸려 했으면 예전 이름으로 (예전 이름이 없으면 비어 있는 랜덤 이름)
      let nameFix;
      { const oldN = old ? normNick(nickOfObj(old.name)) : '', newN = normNick(nickOfObj(d.name));
        if (newN && newN !== oldN && this.nameTaken(newN, id)) { d.name = old && old.name && oldN ? old.name : this.freeRandName(id); nameFix = d.name; } }
      const nmk = normNick(nickOfObj(d.name));
      const s = JSON.stringify(d);
      if (s.length > SAVE_MAX) return J({ error: '데이터가 너무 커요' }, 413);
      const drop = fishCount(old) - fishCount(d);
      this.bak(id, row.data, now, drop >= 3 ? 'drop' : why, drop >= 3 || why === 'legacy');
      const nrev = rev + 1;
      sids.push({ s: sid || 'L' + now, r: nrev }); while (sids.length > SID_KEEP) sids.shift();
      let ds = pj(row.dsid) || {};
      if (tab && sid) { ds[tab] = { s: sid, ts: now }; const ks = Object.keys(ds); if (ks.length > DSID_KEEP) { ks.sort((a, b) => ds[a].ts - ds[b].ts); for (const k of ks.slice(0, ks.length - DSID_KEEP)) delete ds[k]; } }
      this.sql.exec('UPDATE users SET data = ?, updated = ?, rev = ?, sids = ?, dsid = ?, seen = ?, nmk = ? WHERE id = ?', s, now, nrev, JSON.stringify(sids), JSON.stringify(ds), now, nmk, id);
      return J({ ok: true, at: now, rev: nrev, merged: why === 'legacy' || undefined, nameFix });
    }
    if (op === 'logout') { this.sql.exec('DELETE FROM sessions WHERE token = ?', body.token); return J({ ok: true }); }
    return J({ error: 'not found' }, 404);
  }
}

// 🚚 이전 주소 → 새 주소(amollang.com) 이사 페이지
//  out: 이전 주소에서 이 기기 기록(localStorage)을 서버에 15분 동안 맡기고 → amollang.com/?mv=번호 로 이동
//  in : 새 주소에서 맡긴 기록을 한 번만 받아 이 기기에 넣고 → 게임 시작
//  · 새 주소에 이미 기록이 있으면 덮어쓰지 않고 물어봐요 (같은 계정이면 그냥 들어가요)
function movePage(mode) {
  const html = `<!doctype html><html lang="ko"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><link rel="canonical" href="${SITE}/"><title>아몰랑아일랜드 · 새 주소로 이사 중</title>
<style>body{margin:0;min-height:100vh;display:flex;align-items:center;justify-content:center;background:linear-gradient(180deg,#8fd3f4,#3aa0d8);font-family:"Pretendard","Apple SD Gothic Neo","Noto Sans KR",system-ui,sans-serif;color:#3a3326;word-break:keep-all;overflow-wrap:anywhere}
.c{box-sizing:border-box;width:100%;max-width:420px;margin:0 16px;background:#fffaf0;border-radius:24px;padding:26px 22px 22px;text-align:center;box-shadow:0 20px 60px rgba(0,0,0,.25)}.e{font-size:46px}h1{font-size:19px;margin:8px 0 6px;line-height:1.45}h1 b{color:#1f7fc4}p{font-size:14px;line-height:1.6;color:#6b5f4a;margin:8px 0 0}
.sp{width:28px;height:28px;margin:14px auto 0;border:4px solid #cfe8f7;border-top-color:#3aa0d8;border-radius:50%;animation:r 1s linear infinite}@keyframes r{to{transform:rotate(360deg)}}
.bt{display:flex;flex-direction:column;gap:8px;margin-top:16px}.bt small{font-size:12px}.bt button,.bt a{border:0;border-radius:14px;padding:12px 14px;font-weight:800;font-size:15px;font-family:inherit;cursor:pointer;text-decoration:none;display:block}.p{background:#4cc38a;color:#fff}.g{background:#eef1f5;color:#4a5568}.w{background:#fff0ee;color:#9a3b2e}
.k{display:inline-block;white-space:nowrap}</style></head><body><div class="c"><div class="e">🏝️</div><h1>아몰랑아일랜드가<br><b>amollang.com</b>으로 이사했어요!</h1><p id="m">이 기기의 기록을 챙겨서 <span class="k">새 주소로 옮기는 중이에요…</span></p><div class="sp" id="sp"></div><div class="bt" id="bt" hidden></div></div>
<script>(async()=>{const NEW=${JSON.stringify(SITE)},MODE=${JSON.stringify(mode)};const $=i=>document.getElementById(i);const go=u=>location.replace(u);
const isG=k=>/^(monggeul|amollang)-/.test(k);const ls=(()=>{try{return localStorage}catch(e){return null}})();
const keys=()=>{const a=[];if(ls)for(let i=0;i<ls.length;i++){const k=ls.key(i);if(k)a.push(k);}return a;};
const say=(t,btns)=>{$('m').innerHTML=t;$('sp').hidden=true;const b=$('bt');b.innerHTML='';b.hidden=!btns||!btns.length;for(const[x,c,fn]of btns||[]){const e=document.createElement('button');e.className=c;e.innerHTML=x;e.onclick=fn;b.appendChild(e);}};
const fp=d=>{let h=0;const s=JSON.stringify(Object.keys(d).sort().map(k=>[k,d[k]]));for(let i=0;i<s.length;i++)h=(h*31+s.charCodeAt(i))|0;return s.length+':'+h;};
const acct=v=>{try{return(JSON.parse(v||'null')||{}).id||''}catch(e){return''}};
const call=async(op,body)=>{const r=await fetch('/api/acct/'+op,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(body)});const j=await r.json().catch(()=>({}));if(!r.ok||!j.ok)throw new Error(j.error||('오류 '+r.status));return j;};
if(MODE==='out'){
 const d={};for(const k of keys())if(isG(k)&&k!=='amollang-moved')d[k]=ls.getItem(k);
 if(!Object.keys(d).length){go(NEW+'/');return;}
 const f=fp(d);try{if(ls.getItem('amollang-moved')===f){go(NEW+'/');return;}}catch(e){}
 const out=async()=>{say('이 기기의 기록을 챙겨서 <span class="k">새 주소로 옮기는 중이에요…</span>');$('sp').hidden=false;
  try{const j=await call('move-put',{d});try{ls.setItem('amollang-moved',f);}catch(e){}go(NEW+'/?mv='+j.code);}
  catch(e){say('기록을 옮기지 못했어요 <span class="k">('+String(e.message).replace(/[<>&]/g,'')+')</span><br>인터넷 연결을 확인하고 다시 해 주세요.',[['다시 시도','p',out],['이전 주소에서 계속하기','g',()=>go('/?stay=1')]]);}};
 out();return;}
/* in: 새 주소 */
let d=null;try{d=(await call('move-get',{code:new URL(location.href).searchParams.get('mv')})).d;}
catch(e){say('옮길 기록을 찾지 못했어요 <span class="k">('+String(e.message).replace(/[<>&]/g,'')+')</span><br>이전 주소로 다시 들어오면 한 번 더 옮겨 드려요.',[['새 주소로 바로 들어가기','p',()=>go('/')]]);return;}
const put=()=>{for(const k of keys())if(isG(k))ls.removeItem(k);for(const[k,v]of Object.entries(d||{}))if(isG(k)&&typeof v==='string')ls.setItem(k,v);ls.setItem('amollang-moved-in',String(Date.now()));};
try{const mine=keys().filter(k=>isG(k)&&k!=='amollang-moved-in');
 if(!mine.length){put();go('/');return;}
 if(ls.getItem('amollang-moved-in')||(acct(d&&d['monggeul-acct'])&&acct(d['monggeul-acct'])===acct(ls.getItem('monggeul-acct')))){go('/');return;}
 say('이 기기의 <b>amollang.com</b>에도 <span class="k">이미 기록이 있어요.</span><br>어느 기록으로 할까요?',[['지금 새 주소 기록으로 계속하기','p',()=>{try{ls.setItem('amollang-moved-in',String(Date.now()));}catch(e){}go('/');}],['이전 주소 기록으로 바꾸기<br><small style="font-weight:600">(새 주소의 손님 기록은 지워져요)</small>','w',()=>{try{put();}catch(e){}go('/');}]]);}
catch(e){say('이 브라우저는 기록을 저장할 수 없어요.<br>새 주소로 바로 들어가 주세요.',[['새 주소로 들어가기','p',()=>go('/')]]);}
})();</script></body></html>`;
  return new Response(html, { headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', 'x-robots-tag': 'noindex' } });
}

let VER_C = null;
export default {
  async fetch(request, env, cctx) {
    const url = new URL(request.url);
    {
      const host = url.hostname, up = (request.headers.get('Upgrade') || '').toLowerCase() === 'websocket', get = request.method === 'GET' || request.method === 'HEAD';
      // www.amollang.com → amollang.com
      if (host === 'www.' + SITE_HOST && get && !up) return Response.redirect(SITE + url.pathname + url.search, 301);
      // 이전 주소(workers.dev): 첫 화면은 '이사' 페이지 · 다른 화면(관리자 등)은 새 주소로 · 게임 API와 /ws는 그대로
      if (host.endsWith('.workers.dev') && get && !up && !url.pathname.startsWith('/api/') && url.pathname !== '/ws') {
        // 검색 로봇·링크 미리보기: 기록을 옮길 일이 없으니 새 주소로 바로 (영구 이동 301 = 검색 기록도 새 주소로 넘어가요)
        if (BOT_RE.test(request.headers.get('user-agent') || '') && url.pathname !== '/robots.txt') return Response.redirect(SITE + url.pathname + url.search, 301);
        if (url.pathname === '/' || url.pathname === '/index.html') { if (!url.searchParams.has('stay')) return movePage('out'); }
        else if (url.pathname.endsWith('.html')) return Response.redirect(SITE + url.pathname + url.search, 301);
      }
      // 새 주소에서 이사 꾸러미 받기
      if (host === SITE_HOST && get && url.pathname === '/' && /^[0-9a-f]{32}$/.test(url.searchParams.get('mv') || '')) return movePage('in');
    }
    if (url.pathname === '/api/hello') {
      return Response.json({ monggeul: true, cap: CAP, accounts: true, board: true, hof: true }, { headers: { 'cache-control': 'no-store' } });
    }
    if (url.pathname.startsWith('/api/acct/') || url.pathname.startsWith('/api/board/') || url.pathname.startsWith('/api/hof/')) {
      const isBoard = url.pathname.startsWith('/api/board/'), isHof = url.pathname.startsWith('/api/hof/');
      const op = isBoard ? 'board-' + url.pathname.slice('/api/board/'.length) : isHof ? 'hof-' + url.pathname.slice('/api/hof/'.length) : url.pathname.slice('/api/acct/'.length);
      if (![ 'register', 'login', 'load', 'save', 'logout', 'board-list', 'board-post', 'board-del', 'board-reply', 'board-rdel', 'hof-list', 'hof-submit', 'hof-collect', 'hof-rename', 'hof-legend', 'hof-rare', 'hof-sync', 'admin-user', 'admin-bak', 'admin-restore', 'admin-edit', 'admin-gear', 'admin-gift', 'admin-gifts', 'admin-hofls', 'admin-hofset', 'admin-hoffix', 'admin-opls', 'admin-opadd', 'admin-opdel', 'admin-users', 'admin-tmppw', 'admin-pwreqs', 'admin-pwreq-done', 'pw-req', 'admin-idreqs', 'admin-idreq-done', 'id-req', 'admin-notify', 'pw-reset', 'opt', 'q-set', 'q-find', 'q-id', 'pw-q', 'pw-tmp', 'acct-ask', 'admin-acqs', 'admin-acq-done', 'admin-nickfind', 'admin-qainfo', 'name-free', 'move-put', 'move-get', 'acct-info', 'qa-view', 'qa-change', 'mail-check', 'mail-change'].includes(op)) return J({ error: 'not found' }, 404);
      if (op !== 'board-list' && op !== 'hof-list' && request.method !== 'POST') return J({ error: 'POST only' }, 405);
      if (!env.VAULT) return J({ error: '서버 설정 파일(wrangler.jsonc)에 계정 저장소(VAULT)가 없어요. 새 wrangler.jsonc를 올려 주세요' }, 500);
      try {
        const stub = env.VAULT.get(env.VAULT.idFromName('vault'));
        const headers = new Headers({ 'content-type': 'application/json', 'x-ip': request.headers.get('cf-connecting-ip') || '', 'x-origin': SITE });
        const res = await stub.fetch(new Request('https://vault/' + op, { method: 'POST', headers, body: request.method === 'POST' ? await request.text() : '{}' }));
        if (op !== 'hof-legend' && op !== 'hof-rare' && op !== 'hof-submit') return res;
        // ★7·희귀종 축하 · 최장 기록: 모든 섬에 바로 알려요 (응답은 기다리지 않아요)
        const j = await res.json().catch(() => ({}));
        const all = [];
        const fanOut = (path, o) => { const body = JSON.stringify(o); for (let n = 1; n <= MAX_ISLANDS; n++) all.push(env.ISLAND.get(env.ISLAND.idFromName('island-' + n)).fetch('https://island/' + path, { method: 'POST', body }).catch(() => {})); };
        if (j && j.fan && op !== 'hof-submit') fanOut(op === 'hof-rare' ? 'rare' : 'legend', j.fan);
        if (j && j.note) fanOut('note', j.note);
        if (all.length) { if (cctx && cctx.waitUntil) cctx.waitUntil(Promise.all(all)); else await Promise.all(all); }
        if (op === 'hof-submit') { if (j) delete j.note; return J(j || { error: '서버 오류' }, res.status); }
        return J({ ok: !!(j && j.ok), lg: j && j.lg || null, fan: op === 'hof-rare' ? (j && j.fan || null) : undefined, error: j && j.error }, res.status);
      } catch (e) {
        return J({ error: '계정 서버 오류: ' + String(e && e.message || e).slice(0, 120) }, 500);
      }
    }
    if (url.pathname === '/api/ver') {
      // 지금 배포된 화면(index.html)의 빌드 번호 — 오래 열어 둔 창에 '새로고침' 안내를 띄우는 데 써요
      const now = Date.now();
      if (!VER_C || now - VER_C.at > 60e3) {
        let b = '';
        try { const r = await env.ASSETS.fetch(new Request(url.origin + '/')); const t = await r.text(); const m = t.match(/name="amollang-build" content="([^"]+)"/); b = m ? m[1] : ''; } catch {}
        VER_C = { at: now, b };
      }
      return Response.json({ b: VER_C.b }, { headers: { 'cache-control': 'no-store' } });
    }
    if (url.pathname === '/ws') {
      let n = parseInt(url.searchParams.get('island') || '1', 10);
      if (!Number.isInteger(n) || n < 1 || n > MAX_ISLANDS) n = 1;
      const stub = env.ISLAND.get(env.ISLAND.idFromName('island-' + n));
      return stub.fetch(request);
    }
    // 검색 노출(SEO): 주소가 바뀌어도 자동으로 맞는 robots.txt · sitemap.xml · 대표 주소
    if (url.pathname === '/robots.txt' && url.hostname !== SITE_HOST) {
      return new Response(`User-agent: *\nAllow: /\nDisallow: /api/\nDisallow: /ws\n\nSitemap: ${SITE}/sitemap.xml\n`, { headers: { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'public, max-age=3600' } });
    }
    if (url.pathname === '/robots.txt') {
      return new Response(`User-agent: *\nAllow: /\nDisallow: /api/\nDisallow: /ws\n\nUser-agent: Yeti\nAllow: /\nDisallow: /api/\nDisallow: /ws\n\nSitemap: ${SITE}/sitemap.xml\n`, { headers: { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'public, max-age=3600' } });
    }
    if (url.pathname === '/sitemap.xml') {
      const day = new Date().toISOString().slice(0, 10);
      return new Response(`<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n  <url><loc>${SITE}/</loc><lastmod>${day}</lastmod><changefreq>weekly</changefreq><priority>1.0</priority></url>\n</urlset>\n`, { headers: { 'content-type': 'application/xml; charset=utf-8', 'cache-control': 'public, max-age=3600' } });
    }
    const res = await env.ASSETS.fetch(request);
    if (url.pathname === '/' && res.ok && (res.headers.get('content-type') || '').includes('text/html')) {
      const html = (await res.text()).replaceAll('__ORIGIN__', SITE);
      const h = new Headers(res.headers); h.delete('content-length'); h.delete('etag');
      return new Response(html, { status: res.status, headers: h });
    }
    return res;
  },
};
