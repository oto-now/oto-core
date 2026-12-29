// Une section du détail d'un connecteur (`detail-du-connecteur.tsx`) : un filet, son titre, un geste discret à sa droite, son
// contenu. Sans elle, chaque section redirait sa mise en page.
import type { ReactNode } from "react"

type SectionProps = { titre: string; children: ReactNode; zone?: boolean; id?: string; aside?: ReactNode }

/** Une section du détail ; `aside` : un geste discret à droite du titre ; `id` : le titre reçoit le focus d'un repli. */
export function Section({ titre, children, zone = false, id, aside }: SectionProps) {
  return (
    <>
      <hr className="oto-separator" data-orientation="horizontal" />
      <section className={`flex flex-col gap-3 ${zone ? "rounded-lg bg-desk p-4" : ""}`}>
        <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-2">
          <h3 id={id} tabIndex={id ? -1 : undefined} className="oto-section-title">
            {titre}
          </h3>
          {aside}
        </div>
        {children}
      </section>
    </>
  )
}
