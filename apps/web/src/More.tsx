export const morePages = { okr: 'OKR', projects: '项目', team: '团队', settings: '设置' }

export function More() {
  return <>
    <header><h1>更多</h1></header>
    <div className="panel">{Object.entries(morePages).map(([page, title]) => <div className="row" key={page}>
      <button className="btn text" onClick={() => { location.hash = page }}>{title}</button>
    </div>)}</div>
  </>
}
