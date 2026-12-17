import {
  DEEPSEEK_DEFAULT_API_VERSION,
  DEEPSEEK_DEFAULT_BASE_URL,
  DEEPSEEK_DEFAULT_MAX_TOKENS,
  DEEPSEEK_DEFAULT_MAX_USES,
  DEEPSEEK_DEFAULT_MODEL,
  DeepSeekSearchProvider,
} from '@deepseek-ai/dsh-web-search-deepseek'
import { HttpFetchProvider } from '@deepseek-ai/dsh-web-fetch-http'
import { JinaFirstFetchProvider } from './jina-fetch.ts'
import { SEARCH_ENGINE_ID, SearchEngineProvider } from './search-engine.ts'
import { BochaSearchProvider, BraveSearchProvider, ExaSearchProvider, FirecrawlSearchProvider, LinkupSearchProvider, PerplexitySearchProvider, YouSearchProvider, SerperSearchProvider, ZhipuSearchProvider } from './rest-search.ts'
import { FirecrawlFetchProvider } from './firecrawl-fetch.ts'
import { ParallelSearchProvider } from './parallel.ts'
import { TavilySearchProvider } from './tavily.ts'
import { registerNativeSearch, registerNativeFetch, type ProviderConfiguration } from './native-providers.ts'
import { hasWebProvider, type WebRegistry } from './web-registry.ts'
import type { ProviderDescriptor, ProviderOptions, SearchProviderFactory, FetchProviderFactory } from './contracts.ts'

function createJinaFirstProvider(options: ProviderOptions): JinaFirstFetchProvider {
  const limits = {
    maxResponseBytes: 5_000_000, maxBodyChars: options.maxFetchChars,
    timeoutMs: options.timeoutMs, maxRedirects: 5, userAgent: 'dsh-editor/managed-web',
  }
  const readerTimeoutMs = Math.min(15_000, Math.floor(options.timeoutMs / 2))
  return new JinaFirstFetchProvider({
    // Decode a complete JSON envelope before the manager applies maxFetchChars to its content.
    reader: new HttpFetchProvider({ ...limits, maxBodyChars: limits.maxResponseBytes, timeoutMs: readerTimeoutMs }),
    direct: new HttpFetchProvider(limits),
    readerTimeoutMs,
  })
}

export function registerBuiltins(web: WebRegistry, configuration: ProviderConfiguration): () => void {
  const registered: Array<() => void> = []
  const registerSearch = (descriptor: ProviderDescriptor, factory: SearchProviderFactory) => {
    if (descriptor.legacyId && hasWebProvider(web, 'search', descriptor.legacyId)) return () => {}
    if (hasWebProvider(web, 'search', descriptor.id)) return () => {}
    const off = registerNativeSearch(web, configuration, descriptor, factory)
    registered.push(off)
    return off
  }
  const registerFetch = (descriptor: ProviderDescriptor, factory: FetchProviderFactory) => {
    if (descriptor.legacyId && hasWebProvider(web, 'fetch', descriptor.legacyId)) return () => {}
    if (hasWebProvider(web, 'fetch', descriptor.id)) return () => {}
    const off = registerNativeFetch(web, configuration, descriptor, factory)
    registered.push(off)
    return off
  }
  try {
    registerSearch({
      id: SEARCH_ENGINE_ID, label: 'DuckDuckGo', billing: 'none',
      description: '无需注册。免配置搜索后端。',
    }, () => new SearchEngineProvider())
    const parallel = new ParallelSearchProvider()
    registerSearch({
      id: parallel.id, label: 'Parallel (MCP)', billing: 'none',
      description: '将查询发送到 Parallel Search，无需 API Key。',
    }, () => parallel)
    registerSearch({
      id: 'deepseek-managed', legacyId: 'deepseek-official', label: 'DeepSeek 搜索',
      description: '通过 DeepSeek 模型触发服务端搜索，免按次搜索费，仅计模型 Token。',
      defaultBaseURL: DEEPSEEK_DEFAULT_BASE_URL, credentialRef: 'DEEPSEEK_API_KEY',
      credentialShared: true, credentialHint: '与模型设置共用 Key', billing: 'model-and-tools',
      signupUrl: 'https://platform.deepseek.com/api_keys',
    }, options => new DeepSeekSearchProvider(() => ({
      apiKey: options.apiKey, baseURL: options.baseURL ?? DEEPSEEK_DEFAULT_BASE_URL,
      model: DEEPSEEK_DEFAULT_MODEL, apiVersion: DEEPSEEK_DEFAULT_API_VERSION,
      maxTokens: DEEPSEEK_DEFAULT_MAX_TOKENS, maxUses: DEEPSEEK_DEFAULT_MAX_USES,
    })))
    registerSearch({
      id: 'exa', label: 'Exa', description: '独立 Search API。',
      defaultBaseURL: 'https://api.exa.ai', credentialRef: 'DSH_EDITOR_WEB_EXA_API_KEY', billing: 'request',
      signupUrl: 'https://dashboard.exa.ai/api-keys',
    }, options => new ExaSearchProvider({
      apiKey: options.apiKey ?? '', baseURL: options.baseURL ?? 'https://api.exa.ai',
    }))
    registerSearch({
      id: 'brave', label: 'Brave', description: 'Brave Search API。',
      defaultBaseURL: 'https://api.search.brave.com', credentialRef: 'DSH_EDITOR_WEB_BRAVE_API_KEY', billing: 'request',
      signupUrl: 'https://api.search.brave.com',
    }, options => new BraveSearchProvider({ apiKey: options.apiKey ?? '', baseURL: options.baseURL }))
    registerSearch({
      id: 'bocha', label: '博查', description: '中文网页搜索 API。',
      defaultBaseURL: 'https://api.bochaai.com', credentialRef: 'DSH_EDITOR_WEB_BOCHA_API_KEY', billing: 'request',
      signupUrl: 'https://open.bochaai.com',
    }, options => new BochaSearchProvider({ apiKey: options.apiKey ?? '', baseURL: options.baseURL }))
    registerSearch({
      id: 'serper', label: 'Serper', description: 'Google 结果的 Search API。',
      defaultBaseURL: 'https://google.serper.dev', credentialRef: 'DSH_EDITOR_WEB_SERPER_API_KEY', billing: 'request',
      signupUrl: 'https://serper.dev',
    }, options => new SerperSearchProvider({ apiKey: options.apiKey ?? '', baseURL: options.baseURL }))
    registerSearch({
      id: 'firecrawl', label: 'Firecrawl', description: '网页搜索与提取 API。',
      defaultBaseURL: 'https://api.firecrawl.dev', credentialRef: 'DSH_EDITOR_WEB_FIRECRAWL_API_KEY', billing: 'request',
      credentialShared: true, credentialHint: '与 Firecrawl 网页读取共用 Key', signupUrl: 'https://www.firecrawl.dev',
    }, options => new FirecrawlSearchProvider({ apiKey: options.apiKey ?? '', baseURL: options.baseURL }))
    registerSearch({
      id: 'tavily', label: 'Tavily', defaultBaseURL: 'https://api.tavily.com',
      description: 'Search API；固定 basic 检索，不自动升级搜索深度。',
      credentialRef: 'DSH_EDITOR_WEB_TAVILY_API_KEY', billing: 'request',
      signupUrl: 'https://app.tavily.com',
    }, options => new TavilySearchProvider({ apiKey: options.apiKey ?? '', baseURL: options.baseURL }))
    registerSearch({
      id: 'perplexity', label: 'Perplexity', description: 'Search API；返回网页来源，不生成回答。',
      defaultBaseURL: 'https://api.perplexity.ai', credentialRef: 'DSH_EDITOR_WEB_PERPLEXITY_API_KEY', billing: 'request',
      signupUrl: 'https://console.perplexity.ai',
    }, options => new PerplexitySearchProvider({ apiKey: options.apiKey ?? '', baseURL: options.baseURL }))
    registerSearch({
      id: 'you', label: 'You.com', description: '网页与新闻搜索；不额外提取全文。',
      defaultBaseURL: 'https://ydc-index.io', credentialRef: 'DSH_EDITOR_WEB_YOU_API_KEY', billing: 'request',
      signupUrl: 'https://you.com/platform',
    }, options => new YouSearchProvider({ apiKey: options.apiKey ?? '', baseURL: options.baseURL }))
    registerSearch({
      id: 'linkup', label: 'Linkup', description: 'Search API；fast 检索，只返回来源，不生成回答。',
      defaultBaseURL: 'https://api.linkup.so', credentialRef: 'DSH_EDITOR_WEB_LINKUP_API_KEY', billing: 'request',
      signupUrl: 'https://app.linkup.so/sign-up',
    }, options => new LinkupSearchProvider({ apiKey: options.apiKey ?? '', baseURL: options.baseURL }))
    registerSearch({
      id: 'zhipu', label: '智谱', description: '基础搜索 API；固定 search_std，查询不超过 70 个字符。',
      defaultBaseURL: 'https://open.bigmodel.cn', credentialRef: 'DSH_EDITOR_WEB_ZHIPU_API_KEY', billing: 'request',
      signupUrl: 'https://bigmodel.cn/usercenter/proj-mgmt/apikeys',
    }, options => new ZhipuSearchProvider({ apiKey: options.apiKey ?? '', baseURL: options.baseURL }))
    // Register standalone Jina Reader so hosts mounting native `http` still get Jina Markdown extraction.
    registerFetch({
      id: 'jina', label: 'Jina Reader', billing: 'none',
      description: '通过匿名 Jina Reader 提取公开网页 Markdown，失败或内网地址回退本机 HTTP；无需 Key。',
    }, createJinaFirstProvider)
    registerFetch({
      id: 'http-managed', legacyId: 'http', label: '网页读取', billing: 'none',
      description: '优先匿名 Jina Reader 读取，失败后本机 HTTP 直连；无需 Key。',
    }, createJinaFirstProvider)
    registerFetch({
      id: 'firecrawl', label: 'Firecrawl', description: '读取网页 Markdown；与 Firecrawl 搜索共用 Key。',
      defaultBaseURL: 'https://api.firecrawl.dev', credentialRef: 'DSH_EDITOR_WEB_FIRECRAWL_API_KEY', billing: 'request',
      credentialShared: true, credentialHint: '与 Firecrawl 搜索共用 Key', signupUrl: 'https://www.firecrawl.dev',
    }, options => new FirecrawlFetchProvider({ apiKey: options.apiKey ?? '', baseURL: options.baseURL, maxFetchChars: options.maxFetchChars }))
  } catch (error) { for (const off of registered.reverse()) off(); throw error }
  return () => { for (const off of registered.splice(0).reverse()) off() }
}
