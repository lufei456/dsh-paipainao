/* dsh-paipainao 的浏览器半边：侧栏「拍拍脑」入口 + 全局面板。
 * 打包成 DSH 的懒加载模块格式；页面本身由宿主 /paipainao/ 提供。 */
window.__ModuleLoader__.load({
  id: 'dsh-paipainao',
  factory: (require) => {
    const React = require('react')
    const h = React.createElement

    const PANEL_ID = 'paipainao'

    // 软件图标：/home/fat-dragon/文档/拍拍脑/内测/Linux/icon.png
    // 用 alpha 蒙版 + currentColor，浅色/深色主题下都保持图标本身，不出现白底方块。
    const ICON_MASK = 'data:image/png;base64,' + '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'

    function PaipainaoIcon({ size = 16, active = false }) {
      const mask = `url("${ICON_MASK}")`
      return h('span', {
        'aria-hidden': 'true',
        style: {
          width: size,
          height: size,
          display: 'inline-block',
          flex: 'none',
          backgroundColor: 'currentColor',
          opacity: active ? 1 : 0.9,
          WebkitMaskImage: mask,
          maskImage: mask,
          WebkitMaskRepeat: 'no-repeat',
          maskRepeat: 'no-repeat',
          WebkitMaskPosition: 'center',
          maskPosition: 'center',
          WebkitMaskSize: 'contain',
          maskSize: 'contain',
        },
      })
    }

    function PaipainaoPage() {
      const [src] = React.useState(() => {
        try {
          return new URL('paipainao/', document.baseURI).href
        } catch {
          return '/paipainao/'
        }
      })
      return h(
        'div',
        {
          style: {
            width: '100%',
            height: '100%',
            minHeight: 0,
            display: 'flex',
            background: '#745439',
            overflow: 'hidden',
          },
        },
        h('iframe', {
          src,
          title: '拍拍脑 · 我的书房',
          allow: 'clipboard-read; clipboard-write',
          style: {
            width: '100%',
            height: '100%',
            border: 0,
            display: 'block',
            background: '#745439',
          },
        }),
      )
    }

    function apply(ctx) {
      ctx.slots.inject('main', () =>
        ctx.slots.register({ name: 'main', key: PANEL_ID }, PaipainaoPage),
      )
      ctx.slots.inject('sidebar.panellist', () =>
        ctx.slots.register(
          { name: 'sidebar.panellist', id: PANEL_ID, order: 20, label: '拍拍脑' },
          PaipainaoIcon,
        ),
      )
    }

    return { apply, inject: ['slots'], PANEL_ID }
  },
})
