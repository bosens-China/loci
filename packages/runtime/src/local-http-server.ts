import { createReadStream, existsSync, statSync } from 'node:fs'
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import { extname, join, resolve, sep } from 'node:path'
import { pipeline } from 'node:stream/promises'
import type { LocalRuntime } from './local-runtime.js'
import { handleLocalApi } from './local-http-api.js'
import { createForegroundCrawls } from './local-http-crawls.js'
import { json } from './local-http-response.js'

export interface LocalHttpServer {
  port: number
  endpoint: string
  close: () => Promise<void>
}

export interface LocalHttpServerOptions {
  port?: number
  assetsDir?: string
  /** 开发时由本机 Vite 代理转发的固定来源。 */
  devOrigin?: string
  /** 当前应用版本号，用于更新检查接口与缓存比对。 */
  currentVersion?: string
  /** 覆盖更新检查缓存目录（主要用于测试隔离）。 */
  updateCacheDir?: string
  /** 覆盖更新检查请求实现（主要用于测试注入）。 */
  updateFetcher?: typeof fetch
}

/** 本机 Web transport：只绑定回环地址，写请求额外校验 Origin。 */
export async function startLocalHttpServer(
  runtime: LocalRuntime,
  options: LocalHttpServerOptions = {}
): Promise<LocalHttpServer> {
  const crawls = createForegroundCrawls(runtime)
  const server = createServer((request, response) => {
    void handleRequest(request, response).catch((error: unknown) => {
      console.error('本地 Web 请求处理失败', error)
      if (response.headersSent) {
        response.destroy()
        return
      }
      json(response, 500, { error: '本地服务处理请求失败' })
    })
  })

  const handleRequest = async (
    request: IncomingMessage,
    response: ServerResponse
  ): Promise<void> => {
    const port = request.socket.localPort
    const allowed = new Set([`http://127.0.0.1:${port}`, `http://localhost:${port}`])
    const devOrigin =
      options.devOrigin && /^http:\/\/(127\.0\.0\.1|localhost):\d+$/u.test(options.devOrigin)
        ? options.devOrigin
        : undefined
    if (devOrigin) allowed.add(devOrigin)
    if (!allowed.has(`http://${request.headers.host}`))
      return json(response, 403, { error: '无效的 Host' })
    let url: URL
    try {
      url = new URL(request.url ?? '/', 'http://127.0.0.1')
    } catch {
      response.writeHead(400).end()
      return
    }
    if (request.method === 'GET' && url.pathname === '/health') {
      json(response, 200, {
        service: 'loci-local-web',
        pid: process.pid
      })
      return
    }
    if (url.pathname.startsWith('/api/')) {
      const secFetchSite = Array.isArray(request.headers['sec-fetch-site'])
        ? request.headers['sec-fetch-site'][0]
        : request.headers['sec-fetch-site']
      if (
        secFetchSite &&
        secFetchSite !== 'same-origin' &&
        secFetchSite !== 'none' &&
        !(devOrigin && request.headers.origin === devOrigin)
      )
        return json(response, 403, { error: '拒绝跨站请求' })
      if (
        request.method !== 'GET' &&
        request.headers.origin !== undefined &&
        !allowed.has(request.headers.origin)
      )
        return json(response, 403, { error: '无效的 Origin' })
      await handleLocalApi(runtime, request, response, url, crawls, {
        currentVersion: options.currentVersion,
        cacheDir: options.updateCacheDir ?? runtime.cacheDir,
        fetcher: options.updateFetcher
      })
      return
    }
    if (request.method !== 'GET' && request.method !== 'HEAD') {
      response.writeHead(405).end()
      return
    }
    await serveAsset(response, url.pathname, options.assetsDir, request.method === 'HEAD')
  }

  await listen(server, options.port ?? 0)
  const address = server.address()
  const port = typeof address === 'object' && address ? address.port : (options.port ?? 0)
  return {
    port,
    endpoint: `http://127.0.0.1:${port}`,
    close: async () => {
      await close(server)
      await crawls.close()
    }
  }
}

async function serveAsset(
  response: ServerResponse,
  pathname: string,
  assetsDir: string | undefined,
  headOnly: boolean
): Promise<void> {
  if (!assetsDir) {
    const body = fallbackHtml
    response.writeHead(200, {
      'content-type': 'text/html; charset=utf-8',
      'content-length': Buffer.byteLength(body)
    })
    response.end(headOnly ? undefined : body)
    return
  }
  let requested: string
  try {
    requested = pathname === '/' ? 'index.html' : decodeURIComponent(pathname.slice(1))
  } catch (error) {
    if (error instanceof URIError) {
      response.writeHead(400).end()
      return
    }
    throw error
  }
  if (requested.includes('\0')) {
    response.writeHead(400).end()
    return
  }
  const root = resolve(assetsDir)
  let file = resolve(root, requested)
  if (file !== root && !file.startsWith(`${root}${sep}`)) {
    response.writeHead(404).end()
    return
  }
  if (!existsSync(file) || statSync(file).isDirectory()) file = join(root, 'index.html')
  if (!existsSync(file)) {
    response.writeHead(404).end()
    return
  }
  const stat = statSync(file)
  response.writeHead(200, {
    'content-type': contentType(file),
    'content-length': stat.size,
    'cache-control': file.endsWith('index.html')
      ? 'no-cache'
      : 'public, max-age=31536000, immutable'
  })
  if (headOnly) {
    response.end()
    return
  }
  await pipeline(createReadStream(file), response).catch((error: unknown) => {
    if (
      response.destroyed ||
      (error instanceof Error &&
        'code' in error &&
        (error.code === 'ERR_STREAM_PREMATURE_CLOSE' || error.code === 'ECONNRESET'))
    )
      return
    throw error
  })
}

function contentType(path: string): string {
  return (
    {
      '.html': 'text/html; charset=utf-8',
      '.js': 'text/javascript; charset=utf-8',
      '.css': 'text/css; charset=utf-8',
      '.svg': 'image/svg+xml',
      '.png': 'image/png',
      '.ico': 'image/x-icon',
      '.json': 'application/json; charset=utf-8'
    }[extname(path)] ?? 'application/octet-stream'
  )
}

function listen(server: Server, port: number): Promise<void> {
  return new Promise((resolvePromise, reject) => {
    server.once('error', reject)
    server.listen(port, '127.0.0.1', () => {
      server.off('error', reject)
      resolvePromise()
    })
  })
}

function close(server: Server): Promise<void> {
  if (!server.listening) return Promise.resolve()
  return new Promise((resolvePromise, reject) =>
    server.close((error) => (error ? reject(error) : resolvePromise()))
  )
}

const fallbackHtml = `<!doctype html>
<html lang="zh-CN"><meta charset="utf-8"><title>Loci</title>
<body><main><h1>Loci Web 服务已启动</h1><p>Web UI 资源尚未安装，请重新安装或构建 Loci CLI。</p></main></body></html>`
