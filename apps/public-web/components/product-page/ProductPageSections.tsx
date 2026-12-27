import Link from 'next/link'
import type { ProductPage } from '@/content/product-pages'
import { findProductPage } from '@/content/product-pages'
import { ROUTES } from '@/content/site'
import { HeroDemoButton } from '@/components/shared/HeroDemoButton'
import { HealthIcon, type HealthIconName } from '@/components/shared/HealthIcon'
import { InView } from '@/components/motion/InView'
import { WordReveal } from '@/components/motion/WordReveal'
import { SCENES } from '@/components/provider/Scenes'
import { ClosingMesh, PageHero, type PageAction } from '@/components/shared/PageParts'


/**
 * A product page in the providers page's language (owner, 2026-12-19): each part fills
 * about one screen, white sections, the blue mesh only as panels, Forum headings that
 * reveal word by word, at most two compact buttons in one place, 4px corners.
 */

/** The product's promise over the mark grid, then its real screen (or its live scene). */
export function ProductPageHero({ page, primary, secondary }: { page: ProductPage; primary: PageAction; secondary: PageAction }) {
  const view = page.view
  const Scene = 'scene' in view ? SCENES[view.scene] : null
  return <PageHero id="product-title" headline={page.headline} accent={page.accent} lede={page.lede} primary={primary} secondary={secondary}
    scene={Scene ? <Scene /> : undefined} image={'image' in view ? { src: view.image, alt: view.alt } : undefined} />
}

/** Why it matters: the heading on one side, two short lines on the other. */
export function ProductStory({ page }: { page: ProductPage }) {
  return (
    <section className="screen-section product-story border-t border-line bg-white" aria-labelledby="story-title">
      <div className="page-wrap product-story-grid">
        <WordReveal as="h2" id="story-title" className="t-h2" parts={[page.storyTitle]} />
        <div className="product-story-text">
          {page.story.map((line, index) => <WordReveal key={line} className="t-lede" step={0.015} delay={0.3 + index * 0.5} parts={[line]} />)}
        </div>
      </div>
    </section>
  )
}

/** How the team uses it: the product's live scene beside six numbered steps, then one action. */
export function ProductSteps({ page, action }: { page: ProductPage; action: PageAction }) {
  const hasOwnScene = !('scene' in page.view)
  const Scene = hasOwnScene ? SCENES[page.slug] : null
  return (
    <section className="screen-section product-steps bg-white" aria-labelledby="steps-title">
      <div className="page-wrap">
        <WordReveal as="h2" id="steps-title" className="t-h2" parts={[page.stepsTitle]} />
        <InView className={Scene ? 'product-steps-grid' : 'product-steps-grid product-steps-grid--wide'} amount={0.15} attr="shown">
          {Scene ? <div className="product-block product-steps-scene"><Scene /></div> : null}
          <div className="product-steps-side">
            <ol className="product-step-list">
              {page.steps.map((step, index) => (
                <li key={step.title} className="product-step" style={{ '--i': index } as React.CSSProperties}>
                  <span className="product-step-n" aria-hidden="true">{String(index + 1).padStart(2, '0')}</span>
                  <div><h3 className="product-step-title">{step.title}</h3><p className="product-step-body">{step.body}</p></div>
                </li>
              ))}
            </ol>
            <div className="product-steps-action"><HeroDemoButton href={action.href}>{action.label}</HeroDemoButton></div>
          </div>
        </InView>
      </div>
    </section>
  )
}

/** What it works with: one card per connected product, each to its own page. */
export function ProductConnects({ page }: { page: ProductPage }) {
  return (
    <section className="product-connects bg-white py-16 sm:py-24" aria-labelledby="connects-title">
      <div className="page-wrap">
        <WordReveal as="h2" id="connects-title" className="t-h2" parts={['Works with the rest of Health ID.']} />
        <ul className="connect-list">
          {page.connects.map(({ slug, body }) => {
            const other = findProductPage(slug)
            if (!other) return null
            return (
              <li key={slug}>
                <Link href={ROUTES.product(slug)} className="connect-card">
                  <span className="connect-icon" aria-hidden="true"><HealthIcon name={other.icon as HealthIconName} size={20} /></span>
                  <span className="connect-name">{other.name}</span>
                  <span className="connect-body">{body}</span>
                </Link>
              </li>
            )
          })}
        </ul>
      </div>
    </section>
  )
}

/** The last word for this product. */
export function ProductClosingPanel({ page, primary, secondary }: { page: ProductPage; primary: PageAction; secondary: PageAction }) {
  return <ClosingMesh title={page.closingTitle} body={page.closingBody} primary={primary} secondary={secondary} />
}
