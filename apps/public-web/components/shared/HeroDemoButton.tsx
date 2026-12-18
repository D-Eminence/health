import type { AnchorHTMLAttributes } from 'react'

type HeroDemoButtonProps = Omit<AnchorHTMLAttributes<HTMLAnchorElement>, 'href'> & {
  href?: string
  size?: 'sm' | 'md'
  variant?: 'primary' | 'secondary'
}

/**
 * Shared by demo and patient actions. The label says where it goes, so the
 * button carries no arrow (owner, 2026-12-18).
 */
export function HeroDemoButton({ href = '#demo', className, size = 'md', variant = 'primary', children = 'Book a demo', ...props }: HeroDemoButtonProps) {
  return (
    <a {...props} href={href} data-variant={variant} className={`hero-demo-button${size === 'sm' ? ' hero-demo-button--sm' : ''}${className ? ` ${className}` : ''}`}>
      <span className="hero-demo-button-label">{children}</span>
    </a>
  )
}
