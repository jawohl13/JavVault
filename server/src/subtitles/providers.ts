/**
 * The cloud services that can translate: WhisperJAV's, and DeepL. Names, default models and the variable a key
 * goes in are, but for DeepL, those of whisperjav/translate/providers.py (1.10.4).
 */
export const PROVIDERS = {
  deepseek: {
    name: 'DeepSeek',
    model: 'deepseek-flash',
    env: 'DEEPSEEK_API_KEY',
    keysAt: 'https://platform.deepseek.com/api_keys',
  },
  gemini: {
    name: 'Gemini',
    model: 'gemini-3.6-flash',
    env: 'GEMINI_API_KEY',
    keysAt: 'https://aistudio.google.com/apikey',
  },
  claude: {
    name: 'Claude',
    model: 'claude-haiku-5-5',
    env: 'ANTHROPIC_API_KEY',
    keysAt: 'https://console.anthropic.com/settings/keys',
  },
  gpt: {
    name: 'GPT',
    model: 'gpt-6-luna',
    env: 'OPENAI_API_KEY',
    keysAt: 'https://platform.openai.com/api-keys',
  },
  openrouter: {
    name: 'OpenRouter',
    model: 'deepseek/deepseek-v4-flash',
    env: 'OPENROUTER_API_KEY',
    keysAt: 'https://openrouter.ai/keys',
  },
  glm: {
    name: 'GLM (Zhipu AI)',
    model: 'glm-4.7-flash',
    env: 'GLM_API_KEY',
    keysAt: 'https://open.bigmodel.cn/usercenter/apikeys',
  },
  groq: {
    name: 'Groq',
    model: 'openai/gpt-oss-120b',
    env: 'GROQ_API_KEY',
    keysAt: 'https://console.groq.com/keys',
  },
  opencode: {
    name: 'OpenCode',
    model: 'deepseek-v4.1-flash',
    env: 'OPENCODE_API_KEY',
    keysAt: 'https://opencode.ai/auth',
  },
  /** JavVault asks it by itself (deepl.ts). There is no model to choose. */
  deepl: {
    name: 'DeepL',
    model: '',
    env: null,
    keysAt: 'https://www.deepl.com/your-account/keys',
  },
} as const;

export type ProviderId = keyof typeof PROVIDERS;
export const PROVIDER_IDS = Object.keys(PROVIDERS) as ProviderId[];
export const isProvider = (v: unknown): v is ProviderId =>
  typeof v === 'string' && Object.hasOwn(PROVIDERS, v);

/** What is saved for a service. */
export interface CloudAccount {
  key: string;
  /** Absent: the one WhisperJAV would take. */
  model?: string;
}
export type CloudAccounts = Partial<Record<ProviderId, CloudAccount>>;
