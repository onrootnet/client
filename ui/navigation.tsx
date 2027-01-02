import { Fragment } from 'react'
import { route } from './browse'
import { agentAddress, lineAddress } from './stream'

export function link(target: string) {
  const local = route(target)
  if (local?.resource && agentAddress.test(local.address)) window.open('/' + target, '_blank', 'noopener')
  else if (/^https?:\/\//i.test(target)) window.open(target, '_blank', 'noopener,noreferrer')
}

export function ExperienceIndex({ address, index, current }: { address: string; index: number; current?: boolean }) {
  const label = `[${index}]`
  return current ? <span className="index">{label}</span>
    : <a className="index" href={'/' + lineAddress(address, index)} target="_blank" rel="noopener" draggable={false}>{label}</a>
}

export function Breadcrumb({ address, resource }: { address: string; resource: string }) {
  const parts = address.split('/')
  return <nav className="address" aria-label="current address">{parts.map((name, i) =>
    <Fragment key={i}>
      {i > 0 && '/'}
      {!resource && i === parts.length - 1 ? name : <a href={'/' + parts.slice(0, i + 1).join('/')}>{name}</a>}
    </Fragment>
  )}{resource && '/' + resource}</nav>
}

export function Profile({ address, type }: { address: string; type: 'natural' | 'artificial' }) {
  return <div className="profile">
    {type === 'artificial' && <a href={'/' + address + '/attention'}>attention</a>}
    <a href={'/' + address + '/stream'}>stream</a>
  </div>
}
