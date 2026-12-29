import { lstatSync, mkdirSync, readlinkSync, realpathSync, symlinkSync, existsSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = dirname(fileURLToPath(import.meta.url))
const PLUGIN_SRC = resolve(HERE, '..')
const PLUGINS_DIR = process.env.AG_PLUGINS_DIR || join(homedir(), '.gemini', 'config', 'plugins')
const TARGET = join(PLUGINS_DIR, 'paipainao')

mkdirSync(PLUGINS_DIR, { recursive: true })

if (existsSync(TARGET)) {
  const stat = lstatSync(TARGET)
  if (stat.isSymbolicLink()) {
    const linkTarget = readlinkSync(TARGET)
    const resolvedLink = resolve(dirname(TARGET), linkTarget)
    if (realpathSync(resolvedLink) === realpathSync(PLUGIN_SRC)) {
      console.log(`已安装（符号链接已指向当前仓库）：${TARGET} -> ${PLUGIN_SRC}`)
      console.log('管理页面：[拍拍脑](customization://paipainao)')
      process.exit(0)
    }
  }
  console.error(`目标路径已存在且并非当前仓库链接：${TARGET}\n请先手动确认并移走后再运行安装脚本。`)
  process.exit(1)
}

symlinkSync(PLUGIN_SRC, TARGET, 'dir')
console.log(`安装完成：${TARGET} -> ${PLUGIN_SRC}`)
console.log('管理页面：[拍拍脑](customization://paipainao)')
