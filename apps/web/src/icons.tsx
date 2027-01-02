const drawings = {
  bad: 'M7 3h6l4 4v6l-4 4H7l-4-4V7zM10 6.5V11M10 13.5h.01',
  warn: 'M10 3.5 17.5 16.5h-15zM10 8.5V12M10 14.3h.01',
  good: 'M4.5 10.5 8.5 14.5 15.5 6.5',
  note: 'M10 3a7 7 0 1 0 0 14 7 7 0 0 0 0-14M10 9.5v4M10 6.7h.01',
  search: 'M9 3a6 6 0 1 0 0 12A6 6 0 0 0 9 3M13.5 13.5 17 17',
  plus: 'M10 4v12M4 10h12',
  more: 'M4 6h12M4 10h12M4 14h12',
  lock: 'M5 9h10v8H5zM7 9V6.5a3 3 0 0 1 6 0V9',
  close: 'M5 5l10 10M15 5 5 15',
  left: 'M12 5l-5 5 5 5',
  right: 'M8 5l5 5-5 5',
  down: 'M5 8l5 5 5-5',
  clock: 'M10 3a7 7 0 1 0 0 14 7 7 0 0 0 0-14M10 6.5V10l2.5 1.5',
  grip: 'M8 5h.01M12 5h.01M8 10h.01M12 10h.01M8 15h.01M12 15h.01',
  today: 'M4 5h12v11H4zM4 8.5h12M7 3v3M13 3v3M7.5 12l2 2 3.5-3.5',
  plan: 'M4 5h12v11H4zM4 8.5h12M7 3v3M13 3v3M10 8.5V16M4 12h12',
  goal: 'M5 17V4M5 4h10l-2.5 3.5L15 11H5',
  team: 'M7.5 9a2.8 2.8 0 1 0 0-5.6 2.8 2.8 0 0 0 0 5.6M2.5 16c0-3 2-5 5-5s5 2 5 5M13 9.2a2.5 2.5 0 0 0 .3-5M14.5 11.5c2 .5 3 2.2 3 4.5',
  cust: 'M3.5 17V7.5L10 3.5l6.5 4V17zM8 17v-4.5h4V17M7.5 9h.01M12.5 9h.01',
  deal: 'M3.5 4h3.5v12H3.5zM8.3 4h3.5v8H8.3zM13 4h3.5v5H13z',
  doc: 'M5 3h7l3.5 3.5V17H5zM12 3v4h3.5M7.5 10.5h5M7.5 13.5h5',
  staff: 'M10 10a3.3 3.3 0 1 0 0-6.6A3.3 3.3 0 0 0 10 10M3.8 17c0-3.5 2.7-5 6.2-5s6.2 1.5 6.2 5',
  flow: 'M4 4h5v4H4zM11 12h5v4h-5zM6.5 8v6H11',
  pay: 'M3 5.5h14v9H3zM10 12.2a2.2 2.2 0 1 0 0-4.4 2.2 2.2 0 0 0 0 4.4M5.5 10h.01M14.5 10h.01',
  cal: 'M4 5h12v11H4zM4 8.5h12',
  copy: 'M7 7h9v10H7zM4 13V3h9',
  agent: 'M4 7h12v8.5H4zM10 7V3.5M7.5 11v.8M12.5 11v.8M2 10v3M18 10v3',
  sync: 'M4 10a6 6 0 0 1 10.5-4M15 3v3.5h-3.5M16 10a6 6 0 0 1-10.5 4M5 17v-3.5h3.5',
  phone: 'M5 3.5h3l1.3 3.5L7.5 8.5c.8 1.8 2.2 3.2 4 4l1.5-1.8 3.5 1.3v3c0 1-.8 1.5-1.5 1.5C9 16.5 3.5 11 3.5 5c0-.8.5-1.5 1.5-1.5',
  half: 'M10 3a7 7 0 1 0 0 14 7 7 0 0 0 0-14M10 3v14',
  cam: 'M3 6.5h3.5L8 4.5h4l1.5 2H17V16H3zM10 13.7a2.7 2.7 0 1 0 0-5.4 2.7 2.7 0 0 0 0 5.4',
  eye: 'M2.5 10s2.8-5 7.5-5 7.5 5 7.5 5-2.8 5-7.5 5-7.5-5-7.5-5M10 12a2 2 0 1 0 0-4 2 2 0 0 0 0 4',
}

const paths = {
  ...drawings,
  find: drawings.search,
  l: drawings.left,
  r: drawings.right,
  d: drawings.down,
  x: drawings.close,
  ok: drawings.good,
  me: drawings.staff,
}

export function Icon({ name }: { name: keyof typeof paths }) {
  return <svg width="20" height="20" viewBox="0 0 20 20" aria-hidden="true" fill="none"
    stroke="currentColor" strokeWidth={name === 'grip' ? 2.4 : 1.7} strokeLinecap="round" strokeLinejoin="round">
    <path d={paths[name]} />
  </svg>
}
