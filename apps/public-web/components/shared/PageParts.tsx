import Image from 'next/image'
import Link from 'next/link'
import type { ComponentType, ReactNode } from 'react'
import { HeroDemoButton } from '@/components/shared/HeroDemoButton'
import { HealthIcon, type HealthIconName } from '@/components/shared/HealthIcon'
import { InView } from '@/components/motion/InView'
import { WordReveal } from '@/components/motion/WordReveal'
import { Mesh } from '@/components/provider/Scenes'
import { SwipeRail } from '@/components/shared/SwipeRail'

export interface PageAction { readonly label: string; readonly href: string }

/**
 * The parts every page is built from (owner, 2026-12-19), in the providers page's language:
 * white sections that each fill about one screen, the blue mesh only as panels, Forum
 * headings revealed word by word, at most two compact buttons in one place, 4px corners,
 * no eyebrow labels and no captions.
 */

/** The promise centred over the Health ID mark grid, up to two actions, then a real screen or a live scene. */
export function PageHero({ headline, accent, lede, primary, secondary, image, scene, id = 'page-title' }: {
  headline: string
  accent?: string
  lede: string
  primary?: PageAction
  secondary?: PageAction
  image?: { readonly src: string; readonly alt: string }
  scene?: ReactNode
  id?: string
}) {
  return (
    <section className={`provider-hero page-hero relative isolate overflow-hidden bg-white${image || scene ? '' : ' page-hero--text'}`} aria-labelledby={id}>
      <div className="page-wrap flex flex-col items-center gap-5 pt-14 text-center sm:pt-20">
        <WordReveal as="h1" id={id} className="t-h1 hero-title" step={0.06} parts={accent ? [headline + ' ', { text: accent, className: 'text-metal hero-accent' }] : [headline]} />
        <WordReveal className="t-lede max-w-[560px]" step={0.02} delay={0.7} parts={[lede]} />
      </div>
      {primary || secondary ? (
        <div className="hero-actions-rule">
          <div className="button-pair">
            {primary ? <HeroDemoButton href={primary.href}>{primary.label}</HeroDemoButton> : null}
            {secondary ? <HeroDemoButton href={secondary.href} variant="secondary">{secondary.label}</HeroDemoButton> : null}
          </div>
        </div>
      ) : null}
      {image || scene ? <div className="hero-dotted" aria-hidden="true" /> : null}
      {scene ? <div className="hero-scene">{scene}</div> : image ? (
        <Mesh variant={1} className="hero-wide-mesh">
          <InView className="hero-wide" amount={0.08}>
            <div className="snippet-inner">
              <Image src={image.src} alt={image.alt} width={2160} height={1350} sizes="(min-width: 1180px) 1180px, 100vw" priority className="snippet-image" />
            </div>
          </InView>
        </Mesh>
      ) : null}
    </section>
  )
}

/** One block per item, each with its live scene, a name, one line and an optional link; blocks slide up as they arrive. */
export function SceneBlocks({ title, lede, items, label, id }: {
  id?: string
  title: string
  lede?: string
  label: string
  items: readonly { id: string; name: string; icon: string; text: string; Scene: ComponentType; link?: PageAction; anchor?: string }[]
}) {
  return (
    <section id={id} className="scroll-mt-24 border-t border-line bg-white pt-16 sm:pt-24" aria-label={label}>
      <div className="page-wrap">
        <div className="flex max-w-[640px] flex-col gap-4">
          <WordReveal as="h2" className="t-h2" parts={[title]} />
          {lede ? <WordReveal className="t-lede" step={0.02} delay={0.3} parts={[lede]} /> : null}
        </div>
        <SwipeRail as="ul" className="product-blocks product-rail mt-12" label={label} labels={items.map(item => item.name)}>
          {items.map(({ id: key, name, icon, text, Scene, link, anchor }) => (
            <InView as="li" key={key} id={anchor} className="product-block scroll-mt-24" amount={0.15} attr="shown">
              <Scene />
              <div className="product-copy">
                <h3 className="product-name"><HealthIcon name={icon as HealthIconName} size={22} />{name}</h3>
                <p className="product-text">{text}</p>
                {link ? <Link href={link.href} className="product-link">{link.label}</Link> : null}
              </div>
            </InView>
          ))}
        </SwipeRail>
      </div>
    </section>
  )
}

/** The last word: one panel on the blue mesh, one line, up to two actions. */
export function ClosingMesh({ title, body, primary, secondary }: { title: string; body: string; primary: PageAction; secondary?: PageAction }) {
  return (
    <section aria-label="Get started" className="screen-section bg-white py-6">
      <div className="closing-rails">
        <Mesh variant={2} className="closing-panel">
          <div className="flex flex-col items-center gap-4 px-5 text-center">
            <WordReveal as="h2" className="t-h2 closing-title" parts={[title]} />
            <p className="closing-text">{body}</p>
            <div className="button-pair mt-3">
              <HeroDemoButton href={primary.href} className="button-on-dark">{primary.label}</HeroDemoButton>
              {secondary ? <HeroDemoButton href={secondary.href} variant="secondary">{secondary.label}</HeroDemoButton> : null}
            </div>
          </div>
        </Mesh>
      </div>
    </section>
  )
}

/** Questions as native details: no script, searchable, keyboard ready. */
export function FaqList({ title, items }: { title: string; items: readonly { question: string; answer: string }[] }) {
  return (
    <section id="faq" className="screen-section faq-section bg-white" aria-labelledby="faq-title">
      <div className="page-wrap">
        <WordReveal as="h2" id="faq-title" className="t-h2 text-center" parts={[title]} />
        <ul className="faq-list">
          {items.map(item => (
            <li key={item.question}>
              <details className="faq-item">
                <summary>{item.question}<span aria-hidden="true" className="faq-plus"><HealthIcon name="plus" size={14} /></span></summary>
                <p>{item.answer}</p>
              </details>
            </li>
          ))}
        </ul>
      </div>
    </section>
  )
}

/** Plain cards in a grid: a title and a line or two each, 4px corners, rising in one after another. */
export function InfoCards({ items, columns = 3, id, title }: {
  items: readonly { title: string; body: string; detail?: string }[]
  columns?: 1 | 2 | 3
  id?: string
  title?: string
}) {
  return (
    <section className="info-section bg-white" aria-labelledby={title ? id : undefined} aria-label={title ? undefined : 'Details'}>
      <div className="page-wrap">
        {title ? <WordReveal as="h2" id={id} className="t-h2 mb-8" parts={[title]} /> : null}
        <InView as="ul" className={`info-cards info-cards--${columns}`} amount={0.1} attr="shown">
          {items.map((item, index) => (
            <li key={item.title} className="info-card" style={{ '--i': index } as React.CSSProperties}>
              <h3 className="info-card-title">{item.title}</h3>
              {item.detail ? <p className="info-card-detail">{item.detail}</p> : null}
              <p className="info-card-body">{item.body}</p>
            </li>
          ))}
        </InView>
      </div>
    </section>
  )
}
