"""聊天主应用（src/server）与 Φ 图编辑助手（harness）的共享底层事实源。

两侧运行时都 import 得到 server 包（src/main.py 启动时把 src 插进 sys.path，
打包 --collect-submodules server 全收；harness 侧由 main 与 tests/conftest
保证路径）。收编进本包前各自复制的逻辑：
- estimate_tokens：token 估算（原 context.py 与 harness/review.py 各一份）
- PROVIDER_BASE_URLS / OPENCODE_DEFAULT_API_KEY：供应商官方地址（原
  src/server/config.py 与 harness/review.py 各一份，harness 侧缺 opencode）
- resolve_api_key：.env 密钥兜底（src/server/config.resolve_api_key 委托到
  这里的窄口径；harness 侧用宽口径 + deepseek 末位回退）
- validate_model_target / _official_host：模型目标域名校验（原
  src/server/config.py），harness 导不进 src.server.*（src 不是包）也必须同
  口径校验，防「请求体指定 provider + 任意 base_url」把 .env 真实密钥外发
- thinking_request_params：思考程度→上游请求参数映射（原 main.py
  _thinking_request_params），聊天主应用与 Φ助手共用同一张表
- opencode_gateway_headers / PHYMATHIA_USER_AGENT：opencode.ai 网关会话头
  （原 main.py 与 harness/review.py 各一份，仅 session id 来源不同）

只依赖标准库；本模块不得 import 任何使用方。
"""

import ipaddress
import os
import re
from urllib.parse import urlparse


# ====== 上游非 200 的用户可读文案（主聊天 /api/models/chat 与 /api/models/list、
# Φ harness _call_model 三处共用；T43：密钥失效全程不提示、文案只说「上游连接失败」
# 会让用户去查网络而不是换钥匙）======

# 命中即判定为凭证问题（401/403 之外，网关常回 200 前的其他码 + 这类正文）
_CREDENTIAL_ERROR_RE = re.compile(
    r"invalid[ _-]?api[ _-]?key|incorrect[ _-]?api[ _-]?key|invalid[ _-]?credential"
    r"|authentication|unauthorized|api[ _-]?key|access[ _-]?token",
    re.IGNORECASE,
)


def upstream_error_detail(status_code: int, body: str) -> str:
    """非 200 响应的 detail 文案：原样透传状态与正文；判定为密钥/凭证问题时
    追加「到模型设置换钥」引导，不再让用户误判为网络故障。"""
    text = f"上游返回 {status_code}: {body}"
    if status_code in (401, 403) or _CREDENTIAL_ERROR_RE.search(str(body or "")):
        text += "｜密钥可能已失效或无权限：请到「模型设置」检查或更换该模型的 API 密钥"
    return text


# ====== token 估算（与前端同一口径：CJK 1 字符≈1 token，ASCII 4 字符≈1 token）======

def estimate_tokens(text: str) -> int:
    """Cheap token estimate mirroring the frontend: CJK chars count 1, ASCII ~4/1."""
    s = str(text or "")
    cjk = sum(1 for ch in s if "\u4e00" <= ch <= "\u9fff" or "\u3000" <= ch <= "\u303f" or "\uff00" <= ch <= "\uffef")
    return (4 * cjk + (len(s) - cjk) + 3) // 4


# ====== 供应商官方地址（唯一事实源；src/server/config.AI_PROVIDERS 由此派生）======

PROVIDER_BASE_URLS = {
    "deepseek": "https://api.deepseek.com",
    "openai": "https://api.openai.com/v1",
    "opencode": "https://opencode.ai/zen/v1",
    "mimo": "https://api.xiaomimimo.com/v1",
}

# zen 免费档已对第三方关闭（FreeTierError，2026-09-21 实测）；常量保留作兼容，调用方不必硬编码空串
OPENCODE_DEFAULT_API_KEY = ""

_OPENCODE_GO_ALIASES = ("opencode-go", "opencode_go", "opencodego", "go")


# ====== 模型目标（base_url）校验：防 .env 兜底密钥外发到任意域名 ======

def _official_host(provider: str) -> str:
    base = PROVIDER_BASE_URLS.get(provider)
    if base:
        return urlparse(base).netloc
    # opencode-go 的 env 兜底 key 对应 opencode 官方域名
    if provider == "opencode-go" or str(provider or "").lower() in _OPENCODE_GO_ALIASES:
        return urlparse(PROVIDER_BASE_URLS["opencode"]).netloc
    return ""


# RFC1918 私网段（LAN 自建模型允许明文 http 的范围；显式排除 169.254.0.0/16 链路本地/云元数据段）
_PRIVATE_V4_NETWORKS = tuple(
    ipaddress.ip_network(n)
    for n in ("10.0.0.0/8", "172.16.0.0/12", "192.168.0.0/16")
)


def _is_private_ipv4(host: str) -> bool:
    """host 是否为 RFC1918 私网点分十进制 IPv4 整体。"""
    try:
        addr = ipaddress.IPv4Address(host)
    except ValueError:
        return False
    return any(addr in net for net in _PRIVATE_V4_NETWORKS)


def _is_link_local_ip(host: str) -> bool:
    """拒绝 169.254.0.0/16 与 fe80::/10 等链路本地/云元数据地址（含 IPv4 映射的 IPv6）。"""
    try:
        addr = ipaddress.ip_address(host)
    except ValueError:
        return False
    if isinstance(addr, ipaddress.IPv6Address) and addr.ipv4_mapped is not None:
        addr = addr.ipv4_mapped
    return addr.is_link_local


def validate_model_target(provider: str, base_url: str, env_key_used: bool) -> str:
    """校验 AI 代理目标，返回最终 base_url；非法目标抛 ValueError。

    - base_url 必须是合法 http(s) URL（本机模型允许 http://127.0.0.1|localhost）；
    - 使用 .env 兜底密钥时，目标域名必须是该 provider 的官方域名，
      防止「请求体指定 provider=deepseek + 任意 base_url」把 .env 真实密钥外发。

    唯一实现在此（原 src/server/config.py 的照搬，供 src 与 harness 共用）：
    harness 导不进 src.server.*（src 不是包），此前是唯一不校验目标域名的模块，
    请求体写任意 base_url 就能把 .env 末位兜底的 DEEPSEEK_API_KEY 发过去（T98）。
    """
    if not base_url:
        base = PROVIDER_BASE_URLS.get(provider)
        if not base:
            raise ValueError(f"Unknown provider '{provider}' and no base_url provided")
        return base
    try:
        parsed = urlparse(base_url)
    except Exception:
        raise ValueError("Invalid base_url")
    if parsed.scheme not in ("http", "https") or not parsed.netloc:
        raise ValueError("Invalid base_url: must be a valid http(s) URL")
    host = (parsed.hostname or "").lower()
    if not host:
        raise ValueError("Invalid base_url: missing hostname")
    if _is_link_local_ip(host):
        raise ValueError("Invalid base_url: link-local addresses are not allowed")
    is_local = parsed.scheme == "http" and (
        host in ("127.0.0.1", "localhost", "::1", "localhost.localdomain")
        or _is_private_ipv4(host)
    )
    if parsed.scheme != "https" and not is_local:
        raise ValueError("Invalid base_url: remote endpoints must use https")
    if env_key_used:
        official = _official_host(provider)
        if not official or host != official:
            raise ValueError("Env fallback API key can only be sent to the provider's official endpoint")
    return base_url


def resolve_api_key(provider, api_key, base_url="", wide_go=False, deepseek_last_resort=False):
    """解析 API key 的 .env 兜底，返回 (key, env_key_used)。

    env_key_used=True 表示 key 来自 .env 兜底而非用户在模型面板里填写——
    调用方必须把它传给 validate_model_target：env 密钥只允许发往该 provider
    的官方域名，防「请求体指定 provider + 任意 base_url」把 .env 真实密钥
    外发到第三方服务器。

    wide_go：harness 侧的宽口径 opencode-go 识别（provider 别名 + base_url
    含 "zen/go" 嗅探）；窄口径（wide_go=False）只认精确 "opencode-go"，
    供 src/server/config.resolve_api_key 委托使用。
    deepseek_last_resort：harness 历史行为——其他分支都没拿到 key 时最后退
    DEEPSEEK_API_KEY。该末位回退拿到的同样是 .env 密钥，env_key_used 照常置
    True（2026-09-30 安全收紧：此前恒为 False，会让 DEEPSEEK 真实密钥随任意
    base_url 外发）；env 未配置、key 为空串时不算 env 密钥，返回 False。
    """
    if api_key:
        return api_key, False
    if wide_go:
        p = str(provider or "").lower()
        is_go = p in _OPENCODE_GO_ALIASES or "zen/go" in str(base_url or "").lower()
    else:
        is_go = provider == "opencode-go"
    if is_go:
        env = os.getenv("OPENCODE_GO_API_KEY", "") or os.getenv("OPENCODE_API_KEY", "")
        if env:
            return env, True
        if deepseek_last_resort:
            env = os.getenv("DEEPSEEK_API_KEY", "")
            return env, bool(env)
        return "", False
    if provider == "deepseek":
        env = os.getenv("DEEPSEEK_API_KEY", "")
        return env, bool(env)
    if provider == "opencode":
        # opencode 走空密钥兜底（zen 免费档已对第三方关闭，见 PROVIDER_BASE_URLS 上方注）；别家密钥不发网关
        return OPENCODE_DEFAULT_API_KEY, False
    if deepseek_last_resort:
        env = os.getenv("DEEPSEEK_API_KEY", "")
        return env, bool(env)
    return "", False


# ====== 思考程度 → 上游请求参数（src/main.py 与 harness/review.py 共用）======

# 智谱 5.x 代模型（glm-5.3 / glm-5.3-flash / 后续 glm-6…）：思考恒开不可关，
# 强度走 reasoning_effort low/high/max（docs.bigmodel.cn GLM-5.3 页，2026-10-25 检索；
# thinking.type: "disabled" 对这些模型是非法值——上游整请求 400）
_ZHIPU_EFFORT_MODEL_RE = re.compile(r"glm-[5-9](\.|$)")


def thinking_request_params(provider: str, level: str, model: str = "") -> dict:
    """「思考程度」→ 上游请求参数（纯函数，tests 直测）。

    各家 OpenAI 兼容端点的思考字段不统一：OpenAI 系（含 Gemini/OpenRouter/
    Groq/自定义网关）用 reasoning_effort，千问百炼用 enable_thinking，
    智谱/MiMo 用 thinking.type，Ollama 用 think。

    2026-10-25 起档位语义按「滑块档＝真实 API 值」对齐（滑块去掉「跟随默认」档，
    见 models-api.md 当日节）：effort 族 off/low/medium/high/max **全部同名直发**
    （low/medium/high 是 OpenAI 官方三档；max 用户实证 DeepSeek 等支持——不认 max
    的端点由调用方 400 降级链先降 high 重发，再不行剥参退化，见 models_routes
    降级注释；off＝none OpenAI gpt-5.1+）。布尔开关族（qwen/zhipu 旧代/ollama/
    mimo）on/off 直发 enabled/disabled，旧档位 low/high/max 仍按「开」兼容，
    ''（default）依旧不发参数——存储里的 '' 语义没动，只是界面不再展示。

    智谱特例（model 参数识别）：glm-5.x 起思考恒开、thinking.type 仅支持
    enabled，强度改走 reasoning_effort low/high/max（官方默认 max，与用户档位
    一一同名直发）；off 发不出（不发参数，退化＝默认 max），on 发
    thinking.type enabled 兼容。旧代（glm-4.x 等）走布尔开关不变。

    on 对 effort 族无意义（不存在「比默认更开」），不发参数。上游不认识注入
    字段而拒绝整个请求时，由调用方剥掉参数降级重试一次（主应用与 harness 各
    有一级）。Φ 的 T97 相位默认档已于 2026-11-13 退役，六个功能统一跟随槽位档位。

    「floor」地板档（T510，2026-11-21）：strict module 这类小任务不吃思考预算——
    不剥参数（书生 Sage 剥参后默认思考照跑，8000 tok 上限推理烧满正文仍空），改压到
    各家可用的最低思考：effort 族压 low（none/minimal 有端点整请求 400，书生实测；
    low 实测 170 tok 正文完整）、布尔开关族直接关。旧代智谱收 low 会开思考（布尔族
    里特例），属已知边角、轻任务场景罕见。
    """
    p = (provider or "").strip().lower()
    level = (level or "").strip().lower()
    if level == "floor":
        level = "off" if p in ("qwen", "mimo", "ollama") else "low"
    boolean_on = level in ("low", "high", "max", "on")
    boolean_off = level == "off"
    if p == "qwen":
        if boolean_off:
            return {"enable_thinking": False}
        if boolean_on:
            return {"enable_thinking": True}
        return {}
    if p == "zhipu" and _ZHIPU_EFFORT_MODEL_RE.match((model or "").strip().lower()):
        # 智谱 5.x：reasoning_effort low/high/max 同名直发（官方就这三档，默认 max）
        if level in ("low", "high", "max"):
            return {"reasoning_effort": level}
        if level == "on":
            return {"thinking": {"type": "enabled"}}
        if level == "off":
            return {}  # 思考关不掉：不发参数（退化＝默认 max），不发自欺的 disabled
        return {}
    if p in ("zhipu", "mimo"):
        if boolean_off:
            return {"thinking": {"type": "disabled"}}
        if boolean_on:
            return {"thinking": {"type": "enabled"}}
        return {}
    if p == "ollama":
        if boolean_off:
            return {"think": False}
        if boolean_on:
            return {"think": True}
        return {}
    if level == "off":
        # effort 族「关」：reasoning_effort none（OpenAI gpt-5.1+ 正式取值）；
        # 不支持的模型/网关整请求 400 → 调用方剥参重发，退化＝跟随模型默认
        return {"reasoning_effort": "none"}
    if level in ("low", "medium", "high", "max"):
        # 全部同名直发（2026-10-25 深夜：max 恢复为正式档——DeepSeek 等真支持；
        # 不支持的端点由 400 降级链降 high，不在映射层自作主张降档）
        return {"reasoning_effort": level}
    return {}


# ====== opencode.ai 网关会话头 ======

PHYMATHIA_USER_AGENT = "PhyMathia/1.5.2"


def opencode_gateway_headers(base_url: str, session_id: str = "") -> dict:
    """OpenCode 网关（opencode.ai）的会话标识头。

    x-opencode-session 标识调用方：聊天主应用传当前聊天会话 id——同会话保持
    稳定，网关按它路由并优化 prompt 缓存（官方文档：缺失会被列入 problematic
    clients，缓存降级并受滥用监控）；harness 无会话上下文，传进程派生 id
    （同进程内的重试与自检落在同一缓存桶）。User-Agent 按其文档要求标明
    客户端身份而非通用 http 库名（与前端 config.js APP_VERSION 同步）。
    非 opencode.ai 域名不附加任何头。
    """
    if "opencode.ai" not in str(base_url or ""):
        return {}
    return {
        "x-opencode-session": session_id or "phymathia-anonymous",
        "User-Agent": PHYMATHIA_USER_AGENT,
    }
