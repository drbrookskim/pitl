import express from 'express';
import dotenv from 'dotenv';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import os from 'os';
import { spawn, spawnSync } from 'child_process';
import crypto from 'crypto';

dotenv.config();

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const app = express();
const PORT = Number(process.env.PORT) || 7878;
const HOST = '127.0.0.1';
// 예전 포트(4000) 주소에 남은 브라우저 기록을 옮길 수 있도록 같은 서버를 이 포트로도 연다 (0이면 끔)
const LEGACY_PORT = Number(process.env.LEGACY_PORT || 0); // 예전 포트(4000) 기록 이사용. 기본은 끔

// ── Local AI CLI engine config (claude -p / codex / gemini) ──────────────────
const PITL_ENGINE = (process.env.PITL_ENGINE || 'auto').toLowerCase();
const CLAUDE_BIN = process.env.CLAUDE_BIN || 'claude';
const CLAUDE_MODEL = process.env.CLAUDE_MODEL || '';
const CODEX_BIN = process.env.CODEX_BIN || 'codex';
const CODEX_MODEL = process.env.CODEX_MODEL || '';
const GEMINI_BIN = process.env.GEMINI_BIN || 'gemini';
const GEMINI_MODEL = process.env.GEMINI_MODEL || '';
const LLM_TIMEOUT_MS = Number(process.env.LLM_TIMEOUT_MS || process.env.CLAUDE_TIMEOUT_MS) || 10 * 60 * 1000;
// 프로젝트의 CLAUDE.md·AGENTS.md·스킬·훅이 끼어들지 않도록 빈 작업 폴더에서 실행
const cliCwd = path.join(os.tmpdir(), 'pitl-cli-cwd');
fs.mkdirSync(cliCwd, { recursive: true });

// ── 한국어 문장 규칙 (inte-not-ko-slop 스킬의 작성 규칙) ──────────────────────
// 한국어가 들어간 생성 요청이면 시스템 프롬프트 끝에 prompts/ko-writing-style.md 를 붙인다.
// PITL_KO_STYLE=off 로 끌 수 있다.
const KO_STYLE_PATH = path.join(__dirname, 'prompts', 'ko-writing-style.md');
const KO_STYLE_ENABLED = (process.env.PITL_KO_STYLE || 'on').toLowerCase() !== 'off';
let KO_STYLE_GUIDE = '';
if (KO_STYLE_ENABLED) {
    try { KO_STYLE_GUIDE = fs.readFileSync(KO_STYLE_PATH, 'utf-8').trim(); }
    catch (e) { console.warn(`[PITL Engine] 한국어 문장 규칙 파일을 읽지 못했습니다: ${KO_STYLE_PATH}`); }
}
const HANGUL_RE = /[\uAC00-\uD7A3]/;
// lang 이 'en'이면 붙이지 않는다. lang 을 모르면 요청에 한글이 있을 때만 붙인다.
function withKoreanStyle(systemInstruction, userPrompt, lang) {
    if (!KO_STYLE_GUIDE || lang === 'en') return systemInstruction;
    if (lang !== 'ko' && !HANGUL_RE.test(`${systemInstruction}\n${userPrompt}`)) return systemInstruction;
    return `${systemInstruction}\n\n---\n\n${KO_STYLE_GUIDE}`;
}

function probeCli(bin) {
    const res = spawnSync(bin, ['--version'], { encoding: 'utf-8', timeout: 15000 });
    return res.status === 0 ? res.stdout.trim() : null;
}
const CLI_ENGINES = {
    claude: { bin: CLAUDE_BIN, label: 'claude -p', version: probeCli(CLAUDE_BIN) },
    codex: { bin: CODEX_BIN, label: 'codex exec', version: probeCli(CODEX_BIN) },
    gemini: { bin: GEMINI_BIN, label: 'gemini -p', version: probeCli(GEMINI_BIN) },
};
const AVAILABLE_ENGINES = Object.entries(CLI_ENGINES).filter(([, info]) => info.version).map(([name]) => name);
function resolveEngine(requested = PITL_ENGINE) {
    const name = String(requested || PITL_ENGINE).toLowerCase();
    if (name === 'auto') return AVAILABLE_ENGINES[0] || null;
    if (CLI_ENGINES[name]?.version) return name;
    return null;
}
const DEFAULT_ENGINE = resolveEngine();

// ── Local-only guard ─────────────────────────────────────────────────────────
// 브라우저 요청은 원격 사이트에서 와도 IP가 127.0.0.1이므로, Host/Origin 헤더로
// 같은 로컬 origin 또는 허용한 웹 화면(GitHub Pages)에서 온 요청만 받는다 (CSRF / DNS rebinding 차단).
const ALLOWED_HOSTS = new Set([`localhost:${PORT}`, `127.0.0.1:${PORT}`,
    ...(LEGACY_PORT && LEGACY_PORT !== PORT ? [`localhost:${LEGACY_PORT}`, `127.0.0.1:${LEGACY_PORT}`] : [])]);
// GitHub Pages(https://drbrookskim.github.io/pitl/) 및 Cloudflare Pages(https://pitls.pages.dev)에서 연 화면이 이 로컬 서버를 쓸 수 있게 허용할 origin 목록
const ALLOWED_ORIGINS = new Set((process.env.ALLOWED_ORIGINS ?? 'https://drbrookskim.github.io,https://pitls.pages.dev')
    .split(',').map(o => o.trim().replace(/\/$/, '')).filter(Boolean));
function localOnlyGuard(req, res, next) {
    if (!ALLOWED_HOSTS.has(req.headers.host)) {
        return res.status(403).json({ error: '허용되지 않은 Host입니다.' });
    }
    const origin = req.headers.origin;
    if (origin && !ALLOWED_HOSTS.has(origin.replace(/^http:\/\//, ''))) {
        if (!ALLOWED_ORIGINS.has(origin)) {
            return res.status(403).json({ error: '허용되지 않은 Origin입니다.' });
        }
        res.setHeader('Access-Control-Allow-Origin', origin);
        res.setHeader('Vary', 'Origin');
        res.setHeader('Access-Control-Allow-Methods', 'GET, POST, DELETE, OPTIONS');
        res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
        res.setHeader('Access-Control-Max-Age', '600');
        // Chrome 사설망 접근(Private Network Access): 공개 사이트 → localhost 요청 허용
        if (req.headers['access-control-request-private-network']) res.setHeader('Access-Control-Allow-Private-Network', 'true');
        if (req.method === 'OPTIONS') return res.sendStatus(204);
    }
    next();
}

app.use(localOnlyGuard);
app.use(express.json({ limit: '20mb' }));

// 정적 파일은 앱 화면(demo.html)과 소개 페이지만 제공한다 (소스·문서·outputs 노출 방지)
// GitHub Pages에서는 index.html이 소개 페이지, demo.html이 앱이다. 로컬 서버의 첫 화면은 앱이다.
const sendApp = (req, res) => res.sendFile(path.join(__dirname, 'demo.html'));
app.get('/', sendApp);
app.get('/demo.html', sendApp);
app.get('/index.html', sendApp); // 예전 주소 호환
app.get('/intro', (req, res) => res.sendFile(path.join(__dirname, 'index.html')));
app.get('/download.html', (req, res) => res.sendFile(path.join(__dirname, 'download.html')));
app.use('/assets', express.static(path.join(__dirname, 'assets'), { index: false }));
// 공개 기획서(GitHub Pages에도 올라가는 예시 기획서)
app.use('/shared', express.static(path.join(__dirname, 'shared'), { index: false }));

// Ensure directories exist
const workspaceDir = path.join(__dirname, '_workspace');
const outputsDir = path.join(__dirname, 'outputs');
if (!fs.existsSync(workspaceDir)) fs.mkdirSync(workspaceDir);
if (!fs.existsSync(outputsDir)) fs.mkdirSync(outputsDir);

// Shared helper to spawn a local CLI process with timeout and abort handling
function spawnCli(bin, args, stdinText, signal = null, timeoutMs = LLM_TIMEOUT_MS) {
    return new Promise((resolve, reject) => {
        const child = spawn(bin, args, { cwd: cliCwd, stdio: ['pipe', 'pipe', 'pipe'] });
        let stdout = '';
        let stderr = '';
        let timedOut = false;
        const timer = setTimeout(() => { timedOut = true; child.kill('SIGTERM'); }, timeoutMs);

        // 청크 경계에서 한글(멀티바이트 UTF-8)이 깨지지 않도록 스트림 디코딩
        child.stdout.setEncoding('utf8');
        child.stderr.setEncoding('utf8');
        let aborted = false;
        const onAbort = () => { aborted = true; child.kill('SIGTERM'); };
        if (signal) {
            if (signal.aborted) onAbort();
            else signal.addEventListener('abort', onAbort, { once: true });
        }
        child.stdout.on('data', chunk => { stdout += chunk; });
        child.stderr.on('data', chunk => { stderr += chunk; });
        child.on('error', err => {
            clearTimeout(timer);
            reject(new Error(`${bin} 실행 실패: ${err.message}`));
        });
        child.on('close', code => {
            clearTimeout(timer);
            if (signal) signal.removeEventListener('abort', onAbort);
            if (aborted) return reject(new Error('요청이 취소되었습니다.'));
            if (timedOut) return reject(new Error(`${bin} 응답 시간 초과 (${timeoutMs / 1000}s)`));
            resolve({ code, stdout, stderr });
        });
        child.stdin.end(stdinText);
    });
}

function combinePrompts(systemPrompt, userPrompt) {
    return `<SYSTEM_INSTRUCTION>\n${systemPrompt}\n</SYSTEM_INSTRUCTION>\n\n<USER_PROMPT>\n${userPrompt}\n</USER_PROMPT>`;
}

async function callClaude(systemPrompt, userPrompt, signal = null) {
    const args = [
        '-p', '--output-format', 'json', '--tools', '', '--setting-sources', '',
        '--strict-mcp-config', '--disable-slash-commands', '--no-session-persistence',
        '--system-prompt', systemPrompt
    ];
    if (CLAUDE_MODEL) args.push('--model', CLAUDE_MODEL);
    const { code, stdout, stderr } = await spawnCli(CLAUDE_BIN, args, userPrompt, signal);
    let parsed;
    try { parsed = JSON.parse(stdout); }
    catch { throw new Error(`claude -p 출력 파싱 실패 (exit ${code}): ${(stderr || stdout).slice(0, 300)}`); }
    if (parsed.is_error || code !== 0 || !parsed.result) {
        throw new Error(`claude -p 호출 실패: ${parsed.result || parsed.subtype || `exit ${code}`}`);
    }
    return parsed.result;
}

async function callCodex(systemPrompt, userPrompt, signal = null) {
    const outFile = path.join(os.tmpdir(), `pitl-codex-${crypto.randomUUID()}.txt`);
    const args = ['exec', '--skip-git-repo-check', '--ephemeral', '--sandbox', 'read-only', '--color', 'never', '-o', outFile];
    if (CODEX_MODEL) args.push('-m', CODEX_MODEL);
    args.push('-');
    try {
        const { code, stdout, stderr } = await spawnCli(CODEX_BIN, args, combinePrompts(systemPrompt, userPrompt), signal);
        const result = fs.existsSync(outFile) ? fs.readFileSync(outFile, 'utf8').trim() : stdout.trim();
        if (code !== 0 || !result) {
            throw new Error(`codex exec 호출 실패 (exit ${code}): ${(stderr || stdout).slice(0, 300)}`);
        }
        return result;
    } finally {
        try { fs.rmSync(outFile, { force: true }); } catch {}
    }
}

async function callGemini(systemPrompt, userPrompt, signal = null) {
    const args = ['-p', '', '--output-format', 'json', '--skip-trust'];
    if (GEMINI_MODEL) args.push('-m', GEMINI_MODEL);
    const { code, stdout, stderr } = await spawnCli(GEMINI_BIN, args, combinePrompts(systemPrompt, userPrompt), signal);
    let text = '';
    try {
        const parsed = JSON.parse(stdout);
        text = (parsed.response || parsed.result || '').trim();
    } catch {
        text = stdout.trim();
    }
    if (code !== 0 || !text) {
        throw new Error(`gemini -p 호출 실패 (exit ${code}): ${(stderr || stdout).slice(0, 300)}`);
    }
    return text;
}

const ENGINE_HANDLERS = { claude: callClaude, codex: callCodex, gemini: callGemini };

async function callLLM(systemInstruction, userPrompt, signal = null, lang = null, requestedEngine = PITL_ENGINE) {
    const engine = resolveEngine(requestedEngine);
    if (!engine) {
        const target = requestedEngine === 'auto' ? 'claude / codex / gemini' : requestedEngine;
        throw new Error(`사용 가능한 로컬 AI CLI(${target})를 찾을 수 없습니다. 설치 및 로그인 여부를 확인하세요.`);
    }
    const systemPrompt = withKoreanStyle(systemInstruction, userPrompt, lang);
    const text = await ENGINE_HANDLERS[engine](systemPrompt, userPrompt, signal);
    return { text, engine };
}

// Security: Sanitize Filenames
function sanitizeFilename(input) {
    // Remove shell metacharacters and path traversal elements
    let clean = input.replace(/[&|;*?$`"'\s\\\/]/g, '_');
    // Allow only alphanumeric, hyphens, and underscores
    clean = clean.replace(/[^a-zA-Z0-9가-힣-_]/g, '');
    return clean || 'product_planning';
}

// Fallback 3C Framework Analysis Generator (Ohmae Kenichi Strategy Triangle Model)
function generateFallback3C(titleText, lang = 'ko') {
    if (lang === 'en') {
        return `# [Strategy Planning] 3C Framework-Based Environmental Analysis: ${titleText}

## 1. Ohmae Kenichi Strategic Triangle Overview (The 3C Model Overview)
> **Sustainable Differentiation Space = Customer Needs (C1) ∩ Competitor Gaps (C2) ∩ Company Strengths (C3)**
This strategic document is designed to transform the planning constraints of ${titleText} into strategic key success factors (KSFs) based on Ohmae Kenichi's triangular framework.
Through the Why → So What → How thinking process, we understand environmental constraints and derive sustainable differentiation strategies.

---

## 2. Customer Analysis — Demand Side (C1)
* **2.1. Customer Segmentation and Target Definition (Segmentation)**
  * *Segment A (Pain-stricken Office Workers)*: White-collar workers aged 25-45 who suffer from text neck and back pain due to long hours of desk work and find it difficult to visit professional yoga studios.
  * *Segment B (Home Workout & Health Beginners)*: Beginners who find high-cost 1:1 PT burdensome and give up easily on YouTube videos because there is no real-time feedback.
  * *Segment C (Active Silver/Seniors)*: Elderly people who need safe, reliable, low-intensity wellness routines due to reduced joint range of motion and risk of injury.
* **2.2. Jobs-to-be-Done (The essential reason customers 'hire' the service)**
  * "I am not just looking to learn stretching moves; I want to relieve my daily physical pain and fatigue, and 'hire a sustainable health routine that restores my vitality through a 5-minute daily investment'."
* **2.3. Needs Hierarchy**
  * *Functional Needs*: Real-time posture correction feedback, short 5-minute routines by body part, intuitive UI.
  * *Emotional Needs*: Relief from the stress of giving up workouts, a sense of accomplishment every morning, and mental comfort from wellness.
  * *Latent/Social Needs*: Maintaining smart work-life balance, participating in carbon-reducing home training.
* **2.4. Customer Journey & Willingness to Pay (WTP)**
  * *Journey*: Pain awareness → Discovering micro-routines on social media → 3-second free diagnostic scan → First 5-minute care achievement → Transition to B2B wellness benefit subscription or starting personal subscription at 9,900 KRW/month.
  * *WTP*: To lower resistance to monthly subscription costs, offering a 14-day free trial and a matching foam roller package can increase conversion rate by 24 percentage points.

---

## 3. Competitor Analysis — Competition Side (C2)
* **3.1. Competitive Landscape & Positioning (Positioning Map)**
  * *Direct Competitors*: Large enterprise home training apps (Quat, Fitday, etc.). Heavily focused on full-body strength training, leaving the specialized wellness segment of pain management and 'stretching/relaxation' highly underdeveloped.
  * *Indirect Competitors*: General YouTube channels. While free, they cannot analyze user physical data or provide real-time AI posture feedback.
* **3.2. Competitor Strengths & Weaknesses**
  * Major home workout apps rely on high-cost VOD production infrastructures, making them heavy, and they neglect applying real-time Vision AI analysis.
* **3.3. Differentiation Advantage Strategy & KSF (Key Success Factor)**
  * *Differentiation Point*: Lightweight web-based posture recognition achieving 94% accuracy, providing immediate 3-minute feedback routines by pain point.
  * *KSF*: Enabling users to initiate stretching within 10 seconds of running the app, minimizing Time-to-Value.

---

## 4. Company Analysis — Capability Side (C3)
* **4.1. Core Competencies**
  * *Technical Capabilities*: Lightweight web-based posture recognition library and hybrid caching recommendation engine.
  * *Content Assets*: A medical curriculum designed in partnership with 12 orthopedic and chiropractic experts.
* **4.2. Resource Constraints & Value Chain**
  * *Constraints*: Small development team and server cost limits.
  * *Value Chain Efficiency*: Applying a lightweight, intuitive visual interface (REQ-03) based on motion vectors and ASCII instead of expensive VOD, reducing initial R&D effort by 40%.
* **4.3. Strategic Direction & Capabilites to Secure**
  * Aligns with the mission to "restore a light body and healthy habits to modern people," with plans to integrate smart watch body composition analysis APIs within 12 months.

---

## 5. 3C × Product Planning Integration Matrix

| 3C Lens Element | Key Findings (Fact & Insight) | Linked Product Specification | MVP Priority (Must/Should/Could) |
| :--- | :--- | :--- | :--- |
| **Customer** | 2545 white-collar workers avoid waiting more than 7 minutes and crave quick relief under 3 minutes. | Shorter mobile screen entry, one-touch pain area challenge | **Must Have** (REQ-01) |
| **Competitor** | Free YouTube channels cannot correct user posture errors like text neck angles. | Real-time Vision AI camera correction and posture feedback guide | **Must Have** (REQ-02) |
| **Company** | High-quality video production has major budget limits, but motion vector ASCII UI can be built in-house. | 3-Type ASCII Wireframe UI, lightweight rendering | **Must Have** (REQ-03) |
| **Intersection (Concept)** | The sustainable intersection of 3C analysis is '3-Minute Office AI Posture Correcting Stretching' | Ultra-personalized AI wellness monthly subscription service concept | **Must Have** (REQ-04, 05) |
`;
    }

    return `# [전략 기획] 3C 프레임워크 기반 입체적 환경 분석: \${titleText}

## 1. 오마에 겐이치 전략 삼각형 개요 (The 3C Model Overview)
> **지속 가능한 차별화 공간 = Customer 니즈(C1) ∩ Competitor 공백(C2) ∩ Company 강점(C3)**
본 전략서는 오마에 겐이치의 삼각 프레임워크를 기반으로, \${titleText}의 기획 제약 요건을 창의적인 비즈니스 돌파구(KSF)로 치환하기 위해 설계되었습니다.
Why → So What → How 사고 흐름을 통해 환경 제약을 이해하고, 그 안에서 지속 가능한 차별화 전략을 도출합니다.

---

## 2. Customer (고객 분석) — 수요 측면 (C1)
* **2.1. 고객 세분화 및 타깃 정의 (Segmentation)**
  * *세그먼트 A (통증 호소 직장인)*: 장시간 데스크 작업으로 거북목, 허리 통증을 겪으며 전문 요가원 방문이 곤란한 2545 화이트칼라층.
  * *세그먼트 B (홈트 및 건강 입문자)*: 고비용 1:1 PT는 부담스럽고, 유튜브 무료 영상은 올바른 피드백이 없어 작심삼일로 끝나는 초보 홈트층.
  * *세그먼트 C (액티브 실버/시니어)*: 관절 가동 범위 축소로 부상 위험이 있어 저강도의 안전하고 신뢰할 수 있는 전용 웰니스 루틴이 시급한 고령층.
* **2.2. Jobs-to-be-Done (고객이 서비스를 '고용'하는 본질적 이유)**
  * "나는 단순히 스트레칭 동작을 배우려는 것이 아니라, 내 일상적인 신체적 통증과 피로를 해소하고 **'하루 5분 투자를 통해 활기찬 내 삶을 회복하고 지속 가능한 건강 루틴'**을 고용하고 싶다."
* **2.3. 니즈 계층화 (Needs Hierarchy)**
  * *기능적 니즈*: 실시간 자세 교정 피드백, 부위별 5분 초단기 루틴, 직관적 UI.
  * *감성적 니즈*: 작심삼일 스트레스 해소, 매일 아침 성취감 및 웰니스에 의한 심리적 위안.
  * *잠재적/사회적 니즈*: 스마트 워크 라이프 밸런스 유지, 탄소 배출 저감 홈트레이닝 동참.
* **2.4. 구매 의사결정 여정 및 지불 의향 (Customer Journey & WTP)**
  * *여정*: 통증 자각 → SNS 마이크로 루틴 발견 → 3초 무료 진단 스캔 → 첫 5분 케어 성취 → B2B 복지몰 구독 전환 또는 월 9,900원 개인 구독 시작.
  * *WTP (지불 의향)*: 월 구독 비용에 대한 저항을 낮추기 위해 14일 무료 체험 기간 및 맞춤 폼롤러 패키지 결합 시 전환율 24%p 증가 가능.

---

## 3. Competitor (경쟁사 분석) — 경쟁 측면 (C2)
* **3.1. 경쟁 지형도 및 포지셔닝 (Positioning Map)**
  * *직접 경쟁사*: 대기업 홈트레이닝 앱(콰트, 핏데이 등). 전신 근력 강화에 편중되어 있어 특정 통증 관리 및 '스트레칭/이완'이라는 섬세한 웰니스 특화 세그먼트가 절대적으로 낙후됨.
  * *간접 경쟁사*: 범용 유튜브 채널. 무료이지만 실시간 자세 코칭 및 사용자 신체 데이터 분석 기반의 초개인화 처리가 원천 불가능함.
* **3.2. 경쟁사 강·약점 분석 (Competitor Analysis)**
  * 대형 홈트 앱들은 고비용 고화질 VOD 제작 인프라에 의존하여 단가가 무겁고, 실시간 Vision AI 분석 기술 적용에 소홀한 상태임.
* **3.3. 차별화 우위 전략 및 KSF (Key Success Factor)**
  * *차별화 포인트*: 모바일 카메라 기반 온디바이스 AI 자세 정확도 94% 달성 및 통증별 3분 즉각 피드백 루틴 제공.
  * *KSF (핵심 성공 요인)*: 사용자가 앱을 실행하고 10초 이내에 스트레칭을 개시하게 만드는 최소화된 진입 가치 경험(Time-to-Value).

---

## 4. Company (자사 분석) — 역량 측면 (C3)
* **4.1. 자사 핵심 역량 (Core Competencies)**
  * *기술 역량*: 경량화된 웹 기반 자세 인식 라이브러리 및 하이브리드 캐시 추천 엔진 보유.
  * *콘텐츠 자산*: 정형외과 및 도수치료 전문가 12인 네트워킹을 통한 메디컬 전문 커리큘럼 설계 가능.
* **4.2. 자원 제약 및 가치 사슬 (Value Chain & Resource Constraints)**
  * *제약*: 소규모 개발 인력 및 서버 비용의 한계.
  * *가치사슬 효율화*: 고비용 VOD 대신 모션 벡터 및 ASCII 기반의 가볍고 직관적인 비주얼 인터페이스(REQ-03)를 적용하여 초기 R&D 공수 40% 절감.
* **4.3. 전략적 방향성 및 확보 가능 역량**
  * "현대인에게 가벼운 신체와 건강한 습관을 돌려준다"는 미션에 부합하며, 12개월 내 스마트 워치 체성분 분석 API와 연동 가능한 웰니스 모니터링 모듈 확보 계획.

---

## 5. 3C × 상품기획 연결 매트릭스 (Integration Matrix)

| 3C 렌즈 요소 | 핵심 발견사항 (Fact & Insight) | 연결 상품기획 산출물 | MVP 우선순위 배정 |
| :--- | :--- | :--- | :--- |
| **Customer** | 2545 화이트칼라는 7분 이상의 긴 대기 시간을 기피하며 3분 내 짧은 즉각 해소를 갈망함. | 모바일 화면 진입로 단축, 통증 부위 원터치 챌린지 | **Must Have** (REQ-01) |
| **Competitor** | 유튜브 무료 채널은 사용자의 거북목 각도 등 자세 오류를 수정해주지 못함. | 실시간 Vision AI 카메라 교정, 자세 피드백 가이드 | **Must Have** (REQ-02) |
| **Company** | 고품질 비디오 제작은 비용 제약이 크나 모션 벡터 기반 경량 UI는 자사 개발 가능함. | 3-Type ASCII 와이어프레임 UI, 경량 렌더링 | **Must Have** (REQ-03) |
| **교집합 (Concept)** | 3C 분석의 지속 가능한 교집합은 '사무실에서도 3분 내에 끝내는 AI 통증 교정 스트레칭' | 초개인화 AI 웰니스 정기구독 서비스 컨셉 | **Must Have** (REQ-04, 05) |
`;
}

// Fallback MECE Strategy Analysis Generator (McKinsey MECE Model)
function generateFallbackMECE(titleText, lang = 'ko') {
    if (lang === 'en') {
        return `# [Structural Analysis] McKinsey MECE Strategic Planning Analysis: \${titleText}

## 1. Overview and Structural Purpose (MECE Purpose)
This planning document is prepared to verify the business feasibility of the \${titleText} service. It applies the 5 MECE decomposition frameworks to analyze market opportunities, customer value, business specifications, and risk mitigation strategies in a mutually exclusive and collectively exhaustive manner to ensure logical integrity.

---

## 2. [MECE A] Customer Segmentation Analysis (Customer Segmentation Tree)
            We decompose the entire potential customer base into 4 mutually exclusive areas:
            \`\`\`
            Potential Customers
            ├── 1) Hardcore Health Enthusiasts (Goal-oriented, seeking professional coaching and deep analytics)
            ├── 2) Office Worker Wellness Seekers (Pain relief, micro-stretches, and office posture correcting)
            ├── 3) Trend-sensitive MZ Segment (Social viral value and sensitive to design layouts)
            └── 4) Practical Value Seekers (Focus on discounts, instant coupons, and barcode vouchers)
            \`\`\`
* **Structural Consistency Check**: No customer groups are omitted. Every visiting customer belongs to at least one of the 4 areas above.

---

## 3. [MECE B] Customer Value Analysis (Customer Value Breakdown)
We classify the multi-dimensional benefits of the value proposition without overlap:
* **3.1. Functional Value**
  * Taste filtering within 3 seconds, real-time inventory synchronization, automatic allergy liability warnings.
* **3.2. Economic Value**
  * Direct 1,000 KRW voucher issuance for discount, saving opportunity cost by reducing search time.
* **3.3. Emotional Value**
  * Psychological trust by ensuring "no bad recommendations," completely eliminating decision stress.
* **3.4. Social Value**
  * Maximizing inventory turnover for local merchants and achieving eco-friendly zero-waste by lowering waste rate (Target 8.0%).

---

## 4. [MECE C] Market Opportunity Multi-dimensional Analysis (Ansoff Matrix)
We outline all growth and expansion opportunities in a 4-quadrant structure:

| Category | Existing Market (Offline Visitors) | New Market (Online Reservations & Partner Stores) |
| :--- | :--- | :--- |
| **Existing Service**<br>(General Bread Sales) | **[1] Market Penetration**<br>• Offline QR scanning encouragement<br>• Maximize CVR and transaction size | **[3] Market Development**<br>• B2B breakfast supply chain partnerships<br>• Corporate group delivery |
| **New Service**<br>(AI Inventory Curation) | **[2] Service Development**<br>• Inbound AI recommendations<br>• Safe ingredient filters | **[4] Diversification**<br>• F&B POS hardware packaging export<br>• Personalized health food solutions |

---

## 5. [MECE D] Feature Requirements MoSCoW Prioritization (Feature Prioritization)
We decompose product features into 4 exclusive levels to prevent gaps and over-specifying:
* **5.1. Must Have (Essential core features for the MVP phase)**
  * \`REQ-01\`: Mobile web QR code camera scanning and entry path integration.
  * \`REQ-02\`: Preference test and POS API real-time inventory matching algorithm.
  * \`REQ-05\`: Instant discount coupon barcode generation and screen display.
* **5.2. Should Have (High-priority updates for competitive advantage)**
  * \`REQ-04\`: Recommendation reason tag display and 10-minute local caching.
* **5.3. Could Have (Convenience features if resources allow)**
  * \`REQ-03\`: Social media sharing and automatic dark/light theme toggle.
* **5.4. Won't Have (Features deliberately excluded from this sprint)**
  * \`REQ-06\`: User login profiles and Phase 2 allergy filter configuration settings.

---

## 6. [MECE E] Potential Risk Structuralization (Collectively Exhaustive Risk Control)
We identify all possible business and operational obstacles across 5 domains and establish mitigation plans:
* **6.1. Market Risk**
  * *Description*: Customer distrust in the AI recommendation model and stagnation of conversion rate.
  * *Mitigation*: Display recommendation reason tags and issue instant discount coupons to secure early user trials.
* **6.2. Technical Risk**
  * *Description*: Delayed response from partner POS APIs or server crashes during peak hours.
  * *Mitigation*: Enforce a 1.5-second API timeout and immediately fall back to local cached data (10-minute old data).
* **6.3. Operational Risk**
  * *Description*: Offline merchants failing to manage QR codes or errors in coupon settlement.
  * *Mitigation*: Apply standard POS barcode formats for automated settlement with zero extra training required for store owners.
* **6.4. Financial Risk**
  * *Description*: Excessive coupon issuance leading to marketing budget overruns.
  * *Mitigation*: Set a cap on daily coupon issuance and max coupons per store.
* **6.5. Regulatory/Legal Risk**
  * *Description*: Allergy complaints or lawsuits due to incorrect ingredient recommendations.
  * *Mitigation*: Display a mandatory disclaimer footer and force an allergy terms popup before issuing guest coupons.
`;
    }

    return `# [구조화 분석] McKinsey MECE 전략 기획 분석: \${titleText}

## 1. 개요 및 구조화 목적 (MECE Purpose)
본 기획서는 \${titleText} 서비스의 비즈니스 타당성을 검증하기 위해 작성되었습니다. 상품기획 전반의 시장 기회, 고객 제공 가치, 비즈니스 사양 및 리스크 대응 전략을 상호배제(Mutually Exclusive)하고 전체포괄(Collectively Exhaustive)하는 5대 MECE 분해 프레임워크를 적용하여 논리적 완결성을 확보합니다.

---

## 2. [MECE A] 고객 세분화 분석 (Customer Segmentation Tree)
전체 잠재 고객을 중복과 누락 없이 배타적 4가지 영역으로 분해합니다.
\`\`\`
전체 잠재 고객
├── 3) 감성소비/MZ트렌드 세그먼트 (소셜 바이럴 가치 및 디자인 레이아웃 민감형)
└── 4) 실속/가성비추구 세그먼트 (할인 혜택, 즉각 쿠폰, 바코드 바우처 지향형)
\`\`\`
* **구조적 정합성 검증**: 누락 고객군 없음. 모든 내방 고객은 반드시 위 4개 영역 중 최소 1개 이상에 배타적으로 속함.

---

## 3. [MECE B] 고객 제공 가치 분석 (Customer Value Breakdown)
제공 가치의 다차원적 혜택을 중복 없이 계층화합니다.
* **3.1. 기능적 가치 (Functional Value)**
  * 3초 이내 취향 필터링, 실시간 매장 재고 동기화, 알레르기 면책 자동 경고.
* **3.2. 경제적 가치 (Economic Value)**
  * 즉각 1,000원 바우처 발급을 통한 구매 단가 할인, 탐색 시간 단축에 따른 기회비용 세이브.
* **3.3. 감성적 가치 (Emotional Value)**
  * "오추천이 없다"는 심리적 신뢰감 확보, 선택 실패 스트레스의 원천적 소멸.
* **3.4. 사회적 가치 (Social Value)**
  * 로컬 소상공인 재고 소진율 극대화 및 폐기율(Target 8.0%) 저감을 통한 친환경 제로웨이스트 실현.

---

## 4. [MECE C] 시장 기회 다차원 분석 (Ansoff Matrix Opportunity)
시장 확장 경로를 4분면 구조로 전수 도출합니다.

| 구분 | 기존 시장 (오프라인 내방객) | 신규 시장 (온라인 예약 및 제휴 매장) |
| :--- | :--- | :--- |
| **기존 서비스**<br>(일반 빵 판매) | **[1] 시장 침투전략**<br>• 오프라인 매장 QR 스캔 유도<br>• CVR 및 객단가 극대화 | **[3] 시장 개척전략**<br>• 인근 직장인 단체 배달 제휴<br>• 기업 B2B 조식 공급망 개척 |
| **신규 서비스**<br>(AI 재고 큐레이션) | **[2] 서비스 개발전략**<br>• 인바운드 AI 추천 탑재<br>• 매장 내 안심 필터 도입 | **[4] 다각화 전략**<br>• F&B POS 하드웨어 패키지 수출<br>• 개인화 맞춤 건강 식품 솔루션 |

---

## 5. [MECE D] 기능 요구사항 MoSCoW 우선순위 정의 (Feature Prioritization)
개발 스펙의 누락과 오버-스펙을 방지하기 위해 배타적 4단계로 계층 분해합니다.
* **5.1. Must Have (이번 MVP 단계의 필수 불가결한 핵심 기능)**
  * \`REQ-01\`: 모바일 웹 QR 코드 카메라 인식 및 진입로 연동.
  * \`REQ-02\`: 취향 테스트 및 POS API 실시간 재고 연동 알고리즘.
  * \`REQ-05\`: 할인 쿠폰 바코드 즉각 생성 및 화면 출력.
* **5.2. Should Have (경쟁력 확보를 위한 최우선 갱신 요건)**
  * \`REQ-04\`: 맞춤 큐레이션 추천 사유 태그 및 10분 로컬 캐시 처리.
* **5.3. Could Have (개발 여유 시 반영할 편의 요건)**
  * \`REQ-03\`: SNS 공유하기 기능 및 다크/라이트 테마 자동 토글.
* **5.4. Won't Have (의사결정 단계를 위해 이번 스프린트에서 배제하는 요건)**
  * \`REQ-06\`: 사용자 프로필 로그인 및 Phase 2 고도화 알레르기 수동 온/오프 필터 기능.

---

## 6. [MECE E] 잠재 리스크 입체적 구조화 (Collectively Exhaustive Risk Control)
발생할 수 있는 모든 장애 영역을 5개 영역으로 완전 분해하여 완충책을 수립합니다.
* **6.1. 시장 리스크 (Market Risk)**
  * *내용*: AI 추천 모델에 대한 고객 불신 및 전환율 정체.
  * *대응*: 추천 근거 태그 노출 및 즉각 할인 쿠폰 발급을 통해 초기 사용자 트라이얼(Trial) 확보.
* **6.2. 기술 리스크 (Technical Risk)**
  * *내용*: 피크 타임 시 매장 POS API 연동 지연 및 서버 다운.
  * *대응*: API 1.5초 타임아웃 강제 설정 및 백업 로컬 캐시(10분 전 데이터) 즉각 로딩.
* **6.3. 운영 리스크 (Operational Risk)**
  * *내용*: 오프라인 점주의 QR 코드 관리 미흡 및 쿠폰 정산 오차.
  * *대응*: 표준 POS 바코드 포맷을 적용하여 추가 점주 교육이 필요 없는 자동화 정산 규격 연동.
* **6.4. 재무 리스크 (Financial Risk)**
  * *내용*: 쿠폰 발급 과다에 따른 마케팅 비용 초과 및 적자 누적.
  * *대응*: 일일 발급 한도 및 매장당 최대 쿠폰 예외 정책 캡(Cap) 적용.
* **6.5. 규제/법적 리스크 (Regulatory/Legal Risk)**
  * *내용*: 성분 추천 오류로 인한 알레르기 환자 민원 및 법적 손해 배상 소송.
  * *대응*: 기획안 하단 면책 고지 문구 강제 노출 및 비회원 기반 쿠폰 발급 전 알레르기 약관 팝업 강제화.
`;
}
// API: Save User Modified Document Content
app.post('/api/save-edit', (req, res) => {
    const { docKey, content } = req.body;
    
    if (!docKey || !content) {
        return res.status(400).json({ error: "docKey and content are required" });
    }

    try {
        const fileMap = {
            '1pager': '01_strategist_1pager.md',
            'threec': '01_strategist_3c.md',
            'mece': '01_strategist_mece.md',
            'prd': '02_prd_spec.md',
            'wireframe': '03_ux_wireframes.md'
        };

        const fileName = fileMap[docKey];
        if (!fileName) {
            return res.status(400).json({ error: "Invalid docKey" });
        }

        fs.writeFileSync(path.join(workspaceDir, fileName), content);
        console.log(`[Edit Saved] Overwritten ${fileName}`);
        return res.json({ success: true });
    } catch (error) {
        console.error("Save Edit Error:", error.message);
        return res.status(500).json({ error: error.message });
    }
});

// API: Get Planning History List
// ── 기획 기록: 이 컴퓨터의 _workspace/history/ 에 기획 하나당 JSON 파일 하나로 저장한다 ──
// (_workspace/ 는 .gitignore 대상이라 저장소에 올라가지 않는다)
const historyDir = path.join(__dirname, '_workspace', 'history');
fs.mkdirSync(historyDir, { recursive: true });
const HISTORY_DOC_KEYS = ['1pager', 'threec', 'swot', 'stp', 'mece', 'prd', 'wireframe', 'audit', 'prototype'];

function validHistoryKey(title, date) {
    return typeof title === 'string' && title.length > 0 && title.length <= 300 && /^\d{6}$/.test(String(date));
}
function historyFilePath(title, date) {
    const hash = crypto.createHash('sha1').update(title).digest('hex').slice(0, 16);
    return path.join(historyDir, `${date}_${hash}.json`);
}
function readHistoryRecords() {
    return fs.readdirSync(historyDir)
        .filter(name => /^\d{6}_[0-9a-f]{16}\.json$/.test(name))
        .map(name => { try { return JSON.parse(fs.readFileSync(path.join(historyDir, name), 'utf-8')); } catch (e) { return null; } })
        .filter(rec => rec && validHistoryKey(rec.title, rec.date));
}

// API: Save (create or update) a planning record
app.post('/api/history', (req, res) => {
    const item = req.body && req.body.item;
    if (!item || !validHistoryKey(item.title, item.date) || typeof item.docs !== 'object' || !item.docs) {
        return res.status(400).json({ error: 'title, date(YYMMDD), docs are required' });
    }
    try {
        const docs = {};
        for (const key of ['title', 'idea', 'summaryTitle', 'midReview', 'timings', ...HISTORY_DOC_KEYS]) {
            if (item.docs[key] !== undefined) docs[key] = item.docs[key];
        }
        const record = {
            title: item.title,
            date: String(item.date),
            displayTitle: String(item.displayTitle || item.title).slice(0, 200),
            displayDate: String(item.displayDate || ''),
            idea: String(item.idea || ''),
            types: HISTORY_DOC_KEYS.filter(key => typeof docs[key] === 'string' && docs[key].trim()),
            savedAt: new Date().toISOString(),
            docs
        };
        const file = historyFilePath(record.title, record.date);
        fs.writeFileSync(file + '.tmp', JSON.stringify(record));
        fs.renameSync(file + '.tmp', file);
        return res.json({ ok: true });
    } catch (error) {
        console.error('Save History Error:', error.message);
        return res.status(500).json({ error: error.message });
    }
});

app.get('/api/history', (req, res) => {
    try {
        // 목록에는 문서 본문을 빼고 요약 정보만 보낸다
        const saved = readHistoryRecords().map(rec => ({
            title: rec.title, date: rec.date, displayTitle: rec.displayTitle, displayDate: rec.displayDate,
            idea: rec.idea, types: rec.types, finishedAt: rec.docs && rec.docs.timings ? rec.docs.timings.finishedAt || null : null
        }));
        if (!fs.existsSync(outputsDir)) {
            return res.json(saved.sort((a, b) => b.date.localeCompare(a.date)));
        }

        const files = fs.readdirSync(outputsDir);
        const groups = {};

        files.forEach(file => {
            const match = file.match(/^(1pager|prd|wireframe|audit)_(.+)_(\d{6})\.md$/);
            if (match) {
                const [_, type, title, date] = match;
                const key = `${title}_${date}`;
                if (!groups[key]) {
                    const year = '20' + date.slice(0, 2);
                    const month = date.slice(2, 4);
                    const day = date.slice(4, 6);
                    groups[key] = {
                        title: title,
                        date: date,
                        displayTitle: title.replace(/_/g, ' '),
                        displayDate: `${year}-${month}-${day}`,
                        types: []
                    };
                }
                if (!groups[key].types.includes(type)) {
                    groups[key].types.push(type);
                }
            }
        });

        const legacy = Object.values(groups).filter(g => !saved.some(s => s.title === g.title && s.date === g.date));
        const historyList = [...saved, ...legacy].sort((a, b) => {
            return b.date.localeCompare(a.date) || String(b.finishedAt || '').localeCompare(String(a.finishedAt || '')) || a.title.localeCompare(b.title);
        });

        return res.json(historyList);
    } catch (error) {
        console.error("Fetch History Error:", error.message);
        return res.status(500).json({ error: error.message });
    }
});

// API: Load Selected History Item
app.get('/api/history/load', (req, res) => {
    const { title, date, lang } = req.query;
    if (!title || !date) {
        return res.status(400).json({ error: "title and date are required" });
    }
    if (validHistoryKey(title, date) && fs.existsSync(historyFilePath(title, date))) {
        try {
            const rec = JSON.parse(fs.readFileSync(historyFilePath(title, date), 'utf-8'));
            return res.json({ ...rec.docs, title: rec.docs.title || rec.title, idea: rec.docs.idea || rec.idea });
        } catch (error) {
            return res.status(500).json({ error: error.message });
        }
    }
    if (typeof title !== 'string' || sanitizeFilename(title) !== title || !/^\d{6}$/.test(String(date))) {
        return res.status(400).json({ error: "invalid title or date" });
    }

    try {
        const onePagerPath = path.join(outputsDir, `1pager_${title}_${date}.md`);
        const threeCPath = path.join(outputsDir, `threec_${title}_${date}.md`);
        const mecePath = path.join(outputsDir, `mece_${title}_${date}.md`);
        const prdPath = path.join(outputsDir, `prd_${title}_${date}.md`);
        const wireframePath = path.join(outputsDir, `wireframe_${title}_${date}.md`);
        const auditPath = path.join(outputsDir, `audit_${title}_${date}.md`);
        const prototypePath = path.join(outputsDir, `prototype_${title}_${date}.html`);

        const displayTitle = title.replace(/_/g, ' ');
        const doc = {
            title: title,
            '1pager': fs.existsSync(onePagerPath) ? fs.readFileSync(onePagerPath, 'utf-8') : '',
            'threec': fs.existsSync(threeCPath) ? fs.readFileSync(threeCPath, 'utf-8') : generateFallback3C(displayTitle, lang),
            'mece': fs.existsSync(mecePath) ? fs.readFileSync(mecePath, 'utf-8') : generateFallbackMECE(displayTitle, lang),
            'prd': fs.existsSync(prdPath) ? fs.readFileSync(prdPath, 'utf-8') : '',
            'wireframe': fs.existsSync(wireframePath) ? fs.readFileSync(wireframePath, 'utf-8') : '',
            'audit': fs.existsSync(auditPath) ? fs.readFileSync(auditPath, 'utf-8') : '',
            'prototype': fs.existsSync(prototypePath) ? fs.readFileSync(prototypePath, 'utf-8') : ''
        };

        // Populate active workspace files so editing and regeneration are supported instantly
        if (doc['1pager']) fs.writeFileSync(path.join(workspaceDir, '01_strategist_1pager.md'), doc['1pager']);
        if (doc['threec']) fs.writeFileSync(path.join(workspaceDir, '01_strategist_3c.md'), doc['threec']);
        if (doc['mece']) fs.writeFileSync(path.join(workspaceDir, '01_strategist_mece.md'), doc['mece']);
        if (doc['prd']) fs.writeFileSync(path.join(workspaceDir, '02_prd_spec.md'), doc['prd']);
        if (doc['wireframe']) fs.writeFileSync(path.join(workspaceDir, '03_ux_wireframes.md'), doc['wireframe']);
        if (doc['audit']) fs.writeFileSync(path.join(workspaceDir, '04_reviewer_audit.md'), doc['audit']);

        fs.writeFileSync(path.join(workspaceDir, '00_input.md'), `# User Input Idea\n\n${title.replace(/_/g, ' ')}`);

        return res.json(doc);
    } catch (error) {
        console.error("Load History Error:", error.message);
        return res.status(500).json({ error: error.message });
    }
});

// API: Delete a planning history item (every outputs/ file of that title + date)
const HISTORY_FILE_TYPES = ['1pager', 'threec', 'swot', 'stp', 'mece', 'prd', 'wireframe', 'audit'];
app.delete('/api/history', (req, res) => {
    const { title, date } = req.query;
    if (!validHistoryKey(title, date)) {
        return res.status(400).json({ error: "invalid title or date" });
    }

    try {
        let deleted = 0;
        const recordFile = historyFilePath(title, date);
        if (fs.existsSync(recordFile)) { fs.unlinkSync(recordFile); deleted++; }
        if (sanitizeFilename(title) !== title) {
            console.log(`[History Deleted] ${title}_${date} (${deleted} files)`);
            return res.json({ success: true, deleted });
        }
        const names = [
            ...HISTORY_FILE_TYPES.map(type => `${type}_${title}_${date}.md`),
            `prototype_${title}_${date}.html`
        ];
        for (const name of names) {
            const filePath = path.join(outputsDir, name);
            if (path.dirname(filePath) !== outputsDir) continue;
            if (fs.existsSync(filePath)) {
                fs.unlinkSync(filePath);
                deleted++;
            }
        }
        console.log(`[History Deleted] ${title}_${date} (${deleted} files)`);
        return res.json({ success: true, deleted });
    } catch (error) {
        console.error("Delete History Error:", error.message);
        return res.status(500).json({ error: error.message });
    }
});

// ── GET /api/proxy-status ─────────────────────────────────────────────────────
// 브라우저가 로컬 서버 실행 여부 및 로컬 AI CLI(claude / codex / gemini) 사용 가능 여부를 감지하는 엔드포인트
app.get('/api/proxy-status', (req, res) => {
    const active = DEFAULT_ENGINE ? CLI_ENGINES[DEFAULT_ENGINE] : null;
    res.json({
        ok: true,
        proxyAvailable: !!DEFAULT_ENGINE,
        engine: DEFAULT_ENGINE,
        version: active?.version || null,
        availableEngines: AVAILABLE_ENGINES,
        engines: CLI_ENGINES,
        port: PORT,
        message: active
            ? `✅ 로컬 서버 실행 중 — ${active.label} (${active.version})`
            : `⚠️ 서버 실행 중이나 사용 가능한 로컬 AI CLI(claude / codex / gemini)를 찾을 수 없습니다.`
    });
});

// ── POST /api/llm ─────────────────────────────────────────────────────────────
// 브라우저 대신 로컬 AI CLI(claude -p / codex / gemini)로 생성하는 엔드포인트
app.post('/api/llm', async (req, res) => {
    const { systemInstruction, userPrompt, lang, engine: requestedEngine } = req.body || {};
    if (typeof systemInstruction !== 'string' || typeof userPrompt !== 'string' || !systemInstruction || !userPrompt) {
        return res.status(400).json({ error: 'systemInstruction 과 userPrompt 가 필요합니다.' });
    }
    const targetEngine = resolveEngine(requestedEngine);
    if (!targetEngine) {
        return res.status(503).json({ error: `사용 가능한 로컬 AI CLI(${requestedEngine || PITL_ENGINE})를 찾을 수 없습니다.` });
    }

    const ac = new AbortController();
    res.on('close', () => { if (!res.writableEnded) ac.abort(); });
    try {
        const { text, engine } = await callLLM(systemInstruction, userPrompt, ac.signal, lang === 'en' || lang === 'ko' ? lang : null, targetEngine);
        res.json({ ok: true, text, engine });
    } catch (err) {
        if (!res.writableEnded && !ac.signal.aborted) res.status(500).json({ ok: false, error: err.message });
    }
});

// Start Server
if (LEGACY_PORT && LEGACY_PORT !== PORT) {
    app.listen(LEGACY_PORT, HOST, () => console.log(`[PITL Engine] Legacy port ${LEGACY_PORT} open for moving old browser history → opens then redirects to ${PORT}`))
        .on('error', err => console.warn(`[PITL Engine] Legacy port ${LEGACY_PORT} not opened: ${err.message}`));
}
app.listen(PORT, HOST, () => {
    console.log(`[PITL Engine] Server is running on http://localhost:${PORT}`);
    if (ALLOWED_ORIGINS.size) console.log(`[PITL Engine] Also accepting the web app from: ${[...ALLOWED_ORIGINS].join(', ')}`);
    const active = DEFAULT_ENGINE ? CLI_ENGINES[DEFAULT_ENGINE] : null;
    console.log(active
        ? `[PITL Engine] ${active.label} engine ready (${active.version}) | available: ${AVAILABLE_ENGINES.join(', ')}`
        : `[PITL Engine] ⚠️ No local AI CLI found (claude / codex / gemini) — generation is disabled`);
    console.log(KO_STYLE_GUIDE
        ? `[PITL Engine] Korean writing rules on (prompts/ko-writing-style.md)`
        : `[PITL Engine] Korean writing rules off`);
});
