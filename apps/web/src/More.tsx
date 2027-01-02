import { PageLink, SettingsLinks } from './Settings'
import { choose, useTheme } from './theme'
import { Chips, Status } from './ui'

export const morePages = { okr: 'OKR', projects: '项目', team: '团队', settings: '设置' }

const appearance = [
  { value: 'system', label: '跟随系统' },
  { value: 'light', label: '浅色' },
  { value: 'dark', label: '深色' },
] as const

export function More() {
  const { theme, failed } = useTheme()
  return <>
    <header className="set-head">
      <div><h1>更多</h1><p>不常用的都在这里，按用途分组。</p></div>
    </header>
    <div className="two set-two">
      <div className="stack">
        <section className="panel">
          <header className="sh"><h2>工作</h2></header>
          <ul className="set-links">
            <PageLink href="#okr" title="OKR" line="季度和年度的目标、关键结果" />
            <PageLink href="#projects" title="项目和复盘" line="复盘日期和复盘记录" />
            <PageLink href="#tasks" title="任务清单" line="全部任务" />
            <PageLink href="#close" title="结束今天" line="处理今天没做完的事" />
          </ul>
        </section>
        <section className="panel">
          <header className="sh"><h2>设置</h2></header>
          <SettingsLinks />
        </section>
      </div>
      <aside className="panel">
        <header className="sh"><h2>显示</h2></header>
        <Chips label="外观" options={appearance} value={theme} onChange={choose} />
        {failed && <p role="status"><Status kind="warn">这台设备不能保存设置，下次打开会跟随系统。</Status></p>}
      </aside>
    </div>
  </>
}
