import type { Metadata } from 'next'
import type { ReactNode } from 'react'
import Image from 'next/image'
import { Card, Display, Section, Wrap } from '@hid/ui'
import { ProviderNav } from '@/components/layout/SiteNav'
import { SiteFooter } from '@/components/layout/SiteFooter'
import { DemoDialog } from '@/components/shared/DemoDialog'
import { ClosingMesh, PageHero } from '@/components/shared/PageParts'
import { WordReveal } from '@/components/motion/WordReveal'
import { Mesh } from '@/components/provider/Scenes'
import { ROUTES } from '@/content/site'
import { HealthIcon } from '@/components/shared/HealthIcon'
import { HealthIDModuleShowcase } from '@/components/product/HealthIDModuleShowcase'
import { AboutNavigation } from '@/components/about/AboutNavigation'
import { ABOUT_MODULES, APPROACH, AUDIENCES, CARE_STEPS, CONNECTED_SYSTEMS, DEPARTMENTS, FOLDER_SECTIONS, FRAGMENTATION, MIGRATION_STEPS, TEAM, TRUST_PRINCIPLES, WORKFLOW_CONTEXT } from '@/content/about'
import './about.css'

export const metadata: Metadata = {
  title: 'About Health ID',
  description: 'Building the infrastructure for connected healthcare. Discover how Health ID brings identity, records, and healthcare operations into one ecosystem.',
}

/** A section's heading and prose. The eyebrow names the section for the page's own menu only, never above the heading (owner, 2026-12-18). */
function Heading({ id, title, children }: { id: string; eyebrow?: string; title: string; children?: ReactNode }) {
  return <div className="about-heading"><WordReveal as="h2" id={id} className="t-h2" parts={[title]} />{children && <div className="about-prose">{children}</div>}</div>
}

function Flow({ steps, label }: { steps: readonly string[]; label: string }) {
  return <ol aria-label={label} className="about-flow">{steps.map((step, index) => <li key={step}>
    <span className="about-flow-number" aria-hidden="true">{String(index + 1).padStart(2, '0')}</span><span>{step}</span>
    {index < steps.length - 1 && <span className="about-flow-arrow" aria-hidden="true"><HealthIcon name="arrow" size={14} /></span>}
  </li>)}</ol>
}

export default function AboutPage() {
  return <>
    <ProviderNav />
    <main id="main" className="about-page">
      <AboutNavigation />
      <div className="about-content">
      <PageHero id="about-title" headline="Building the infrastructure" accent="for connected healthcare."
        lede="Health ID helps healthcare organisations identify patients, run care, bring old records online and connect their services, around one patient identity."
        primary={{ label: 'Explore our products', href: ROUTES.products }} secondary={{ label: 'Book a demo', href: '#demo' }} />

      <Section labelledBy="why-title" rhythm="tight"><Wrap><div className="about-split">
        <Heading id="why-title" eyebrow="Why Health ID exists" title="Healthcare should not start over every time a patient walks through a new door.">
          <p>Across many healthcare systems, patient information is fragmented across paper folders, disconnected hospital systems, laboratories, pharmacies, outreach programs, and separate providers.</p>
          <p className="font-semibold text-ink">Health ID exists to reduce that fragmentation.</p>
          <p>We are building an ecosystem where identity, records, and healthcare operations can work together while still allowing each organization to use the tools that fit its needs.</p>
        </Heading>
        <ul className="about-fragmentation">{FRAGMENTATION.map((item, index) => <li key={item}><span aria-hidden="true">{String(index + 1).padStart(2, '0')}</span>{item}</li>)}</ul>
      </div></Wrap></Section>

      <Section labelledBy="products-title"><Wrap>
        <Heading id="products-title" eyebrow="What Health ID is" title="More than a patient identity."><p>Health ID started with a simple idea: a patient should not lose continuity of care because they changed hospitals.</p><p>That idea has grown into a wider healthcare infrastructure platform. Today, Health ID brings together:</p></Heading>
        <HealthIDModuleShowcase items={ABOUT_MODULES} embedded />
      </Wrap></Section>

      <Section labelledBy="approach-title"><Wrap>
        <Heading id="approach-title" eyebrow="Our approach" title="Start with what already exists. Connect what comes next."><p>Health ID is not based on the assumption that every healthcare organization needs to replace everything it already uses. Our approach is modular.</p></Heading>
        <ol className="about-approach mt-12">{APPROACH.map((item, index) => <li key={item.label}>
          <span className="about-step-n" aria-hidden="true">0{index + 1}</span><p className="about-approach-label">{item.label}</p><h3 className="font-semibold">{item.title}</h3><p className="about-prose mt-3">{item.body}</p>
          {index < APPROACH.length - 1 && <span className="about-or">OR</span>}
        </li>)}</ol>
      </Wrap></Section>

      <Section labelledBy="patient-title"><Wrap><div className="about-split items-center">
        <Heading id="patient-title" eyebrow="The patient is the common thread" title="Different providers. One continuing health journey.">
          <p>A patient may register at one hospital, perform a test at another laboratory, fill a prescription somewhere else, and receive care months later at a different facility.</p>
          <p>Health ID is designed so those interactions do not have to exist as isolated events.</p><p>With appropriate access and permissions, the patient’s identity becomes the common thread that connects their healthcare journey.</p>
        </Heading>
        <div className="about-folder"><div className="about-folder-tab" aria-hidden="true"><HealthIcon name="file" /> Health ID</div><Display as="h3" size="sm">The patient folder. Reimagined.</Display><ul>{FOLDER_SECTIONS.map(item => <li key={item}><HealthIcon name="file" size={17} /><span>{item}</span><HealthIcon name="check" size={16} /></li>)}</ul></div>
      </div></Wrap></Section>

      <Section labelledBy="paper-title"><Wrap>
        <Heading id="paper-title" eyebrow="From paper to connected care" title="Digital transformation should not mean abandoning the past."><p>Many healthcare organizations hold historical records in physical folders. Health ID Migrate supports document-level OCR extraction, validation, patient confirmation and publication.</p></Heading>
        <Flow steps={MIGRATION_STEPS} label="From paper folder to digital patient folder" />
        <div className="about-callout"><HealthIcon name="file" size={24} /><div><p className="font-semibold">The source document remains associated with the OCR job and its review.</p><p className="about-prose mt-2">Validated information can then be published to the patient record through the supported workflow.</p></div></div>
      </Wrap></Section>

      <Section labelledBy="workflow-title"><Wrap>
        <Heading id="workflow-title" eyebrow="Built around real healthcare workflows" title="Technology should follow the way healthcare teams actually work."><p>Health ID products are designed around role-based workflows. Each stage carries the context the next person needs.</p></Heading>
        <Flow steps={CARE_STEPS} label="An example care workflow" />
        <p className="mb-5 font-semibold">The system is designed so each person sees:</p><ul className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">{WORKFLOW_CONTEXT.map(item => <li className="about-context" key={item}><HealthIcon name="check" /><p>{item}</p></li>)}</ul>
      </Wrap></Section>

      <Section labelledBy="modular-title"><Wrap><div className="about-split">
        <Heading id="modular-title" eyebrow="Designed to be modular" title="Every healthcare organization works differently."><p>A small clinic does not need the same workflow as a teaching hospital or diagnostic centre.</p><p>Health ID offers supported clinical, laboratory, pharmacy, outreach and document routes for authorised teams.</p><p className="font-semibold text-brand">Start with the workflow your team needs.</p></Heading>
        <ul className="about-departments">{DEPARTMENTS.map(item => <li key={item}><HealthIcon name="check" size={18} />{item}</li>)}</ul>
      </div></Wrap></Section>

      <Section labelledBy="interoperability-title"><Wrap><div className="about-split items-center">
        <Heading id="interoperability-title" eyebrow="Interoperability" title="Healthcare systems should be able to work together."><p>Health ID is being built so organizations can either use Health ID products directly or connect existing systems through APIs.</p><p>The long-term goal is not to create another isolated healthcare database. It is to make healthcare information easier to connect securely across the systems and organizations involved in care.</p></Heading>
        <div className="about-api" aria-label="Existing healthcare systems connect through the Health ID API to the Health ID ecosystem"><ul>{CONNECTED_SYSTEMS.map(item => <li key={item}>{item}</li>)}</ul><span className="about-api-arrow" aria-hidden="true"><HealthIcon name="down" size={18} /></span><div className="about-api-hub"><HealthIcon name="code" size={24} />Health ID API</div><span className="about-api-arrow" aria-hidden="true"><HealthIcon name="down" size={18} /></span><div className="about-api-destination">Health ID Ecosystem</div><p className="mt-4 text-xs text-muted">Our direction for connected healthcare.</p></div>
      </div></Wrap></Section>

      <Section labelledBy="trust-title"><Wrap>
        <Heading id="trust-title" eyebrow="Trust, access and accountability" title="Healthcare data requires more than convenience."><p>Our approach to healthcare information is built around concrete principles.</p></Heading>
        <ul className="about-trust mt-10">{TRUST_PRINCIPLES.map(item => <li key={item}><HealthIcon name="shield" size={22} />{item}</li>)}</ul>
        <p className="mt-10 border-t border-line pt-6 text-lg font-medium">Access to healthcare information should be deliberate, visible, and accountable.</p>
      </Wrap></Section>

      <Section labelledBy="audiences-title"><Wrap>
        <Heading id="audiences-title" eyebrow="Who we are building for" title="Built for the healthcare ecosystem." />
        <ul className="about-card-grid mt-10">{AUDIENCES.map(item => <li key={item.title}><Card className="h-full p-6"><Display as="h3" size="sm">{item.title}</Display><p className="mt-3 text-sm/relaxed text-muted">{item.body}</p></Card></li>)}</ul>
      </Wrap></Section>

      <Section labelledBy="team-title" rhythm="tight"><Wrap>
        <Heading id="team-title" eyebrow="Our team" title="The people building Health ID." />
        <ul className="about-card-grid mt-10">{TEAM.map(person => <li key={person.name}>
          <Card className="team-card">
            <div className="team-card-portrait">
              {person.photo ? <Image src={person.photo} alt={person.name} width={640} height={820} className={`team-card-image${person.name === 'Abdulrahman Umar' ? ' team-card-image-abdulrahman' : person.name === 'Abeki Faridat' ? ' team-card-image-abeki' : person.name === 'Hikmah Owoade' ? ' team-card-image-hikmah' : ''}`} /> : <div className="team-card-placeholder" aria-label={`Portrait of ${person.name} coming soon`}><HealthIcon name="person" size={52} /></div>}
            </div>
            <div className="team-card-body">
              <Display as="h3" size="sm">{person.name}</Display>
              <p className="team-card-role">{person.role}</p>
              {person.bio && <p className="team-card-bio">{person.bio}</p>}
              <div className="team-card-link-wrap">
                {person.linkedin ? <>
                <a href={person.linkedin} target="_blank" rel="noopener noreferrer" aria-label={`${person.name} on LinkedIn (opens in a new tab)`} className="team-card-link">
                  <HealthIcon name="linkedin" size={18} />
                  LinkedIn profile
                </a>
                </> : <span className="team-card-link-placeholder" aria-hidden="true" />}
              </div>
            </div>
          </Card>
        </li>)}</ul>
      </Wrap></Section>

      <section aria-labelledby="vision-title" className="screen-section bg-white py-6"><div className="closing-rails">
        <Mesh variant="dark" className="closing-panel about-vision-panel"><div className="flex flex-col items-center gap-5 px-5 text-center">
          <WordReveal as="h2" id="vision-title" className="t-h2 closing-title" parts={['A future where healthcare does not lose the patient between systems.']} />
          <p className="closing-text max-w-[640px]">We are working toward a healthcare ecosystem where a patient’s identity stays the same across care settings, organisations can go digital without discarding their history, and providers can see what they need without rebuilding the patient’s story from the beginning.</p>
          <p className="about-vision-brand">One Identity. Connected Records. Better Care.</p>
        </div></Mesh>
      </div></section>

      <ClosingMesh title="Build a more connected healthcare operation." body="Moving from paper, replacing scattered tools, adding a lab or pharmacy, or connecting your own software: Health ID gives you a way forward."
        primary={{ label: 'Set up your facility', href: ROUTES.providerApplication }} secondary={{ label: 'Explore Health ID', href: ROUTES.products }} />
      </div>
    </main>
    <SiteFooter /><DemoDialog />
  </>
}
