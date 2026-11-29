import type { ComponentPropsWithoutRef } from "react";
import ReactMarkdown, { defaultUrlTransform, type Components } from "react-markdown";
import { i18n } from "@/shared/i18n";
import { cn } from "@/shared/lib/utils";

// Rendu du Markdown des textes légaux (04-UI-SPEC, Typography : rendu Markdown).
//
// Le contenu vient d'un fichier de l'opérateur : il est servi sur une page publique et n'est pas
// maîtrisé par Kessel (T-04-64). Garde-fous, tous vérifiés par legal-markdown.spec.tsx :
// - aucun `rehype-raw` : le HTML brut du fichier est rendu comme du texte, jamais interprété ;
// - `disallowedElements` exclut `img` (aucune image, donc aucun pixel de suivi) ;
// - `urlTransform={defaultUrlTransform}` posé explicitement (le garde-fou ne tient pas à un défaut implicite) :
//   seuls http, https, irc, ircs, mailto et xmpp passent,
//   `javascript:`, `data:` et `vbscript:` sont vidés ; le lien sans href est rendu sans destination ;
// - liens externes en nouvel onglet avec `rel="noopener noreferrer"` (T-04-66).
// Tableaux : la syntaxe de tableau est une extension GFM (`remark-gfm`), paquet non vetté et hors du
// plan ; sans lui un tableau du fichier s'affiche comme texte brut. Aucun mapping `table` n'est donc
// câblé ici : à ajouter avec `remark-gfm` si l'opérateur en a besoin (voir SUMMARY, décision différée).

const DISALLOWED_ELEMENTS = ["img"];
const EXTERNAL_URL = /^(https?:)?\/\//i;

interface MarkdownRoot {
  children: Array<{ type: string; depth?: number }>;
}

// Le premier h1 du fichier est le titre du document, déjà rendu en h1 par la page (titre de l'API) :
// il n'est pas répété, même précédé d'un avertissement (cas des modèles). Les h1 suivants restent rendus, en h2.
// Plugin remark sans état : chaque analyse part d'un arbre neuf, StrictMode peut rendre deux fois sans effet.
function removeDocumentTitle() {
  return (tree: MarkdownRoot): void => {
    const titleIndex = tree.children.findIndex((node) => node.type === "heading" && node.depth === 1);
    if (titleIndex !== -1) tree.children.splice(titleIndex, 1);
  };
}

const REMARK_PLUGINS = [removeDocumentTitle];

type ElementProps<T extends keyof React.JSX.IntrinsicElements> = Omit<
  ComponentPropsWithoutRef<T>,
  "ref"
> & { node?: unknown };

function MarkdownLink({ node: _node, href, className, ...props }: ElementProps<"a">) {
  const isExternal = href !== undefined && EXTERNAL_URL.test(href);
  return (
    <a
      {...props}
      href={href || undefined}
      target={isExternal ? "_blank" : undefined}
      rel={isExternal ? "noopener noreferrer" : undefined}
      className={cn("break-all text-slate-900 underline underline-offset-2", className)}
    />
  );
}

const components: Components = {
  // Le titre du document vient de l'API : un h1 du fichier devient h2 (un seul h1 par page).
  h1: ({ node: _node, className, ...props }) => (
    <h2 {...props} className={cn("mb-4 text-xl font-semibold tracking-tight text-slate-900", className)} />
  ),
  h2: ({ node: _node, className, ...props }) => (
    <h2 {...props} className={cn("mb-2 mt-8 text-base font-semibold text-slate-900", className)} />
  ),
  h3: ({ node: _node, className, ...props }) => (
    <h3 {...props} className={cn("mb-2 mt-4 text-sm font-semibold text-slate-900", className)} />
  ),
  h4: ({ node: _node, className, ...props }) => (
    <h4 {...props} className={cn("mb-2 mt-4 text-sm font-semibold text-slate-900", className)} />
  ),
  h5: ({ node: _node, className, ...props }) => (
    <h5 {...props} className={cn("mb-2 mt-4 text-sm font-semibold text-slate-900", className)} />
  ),
  h6: ({ node: _node, className, ...props }) => (
    <h6 {...props} className={cn("mb-2 mt-4 text-sm font-semibold text-slate-900", className)} />
  ),
  p: ({ node: _node, className, ...props }) => (
    <p {...props} className={cn("mb-4 text-sm leading-normal text-slate-900", className)} />
  ),
  ul: ({ node: _node, className, ...props }) => (
    <ul {...props} className={cn("mb-4 list-disc space-y-1 pl-6 text-sm leading-normal", className)} />
  ),
  ol: ({ node: _node, className, ...props }) => (
    <ol {...props} className={cn("mb-4 list-decimal space-y-1 pl-6 text-sm leading-normal", className)} />
  ),
  a: MarkdownLink,
  strong: ({ node: _node, className, ...props }) => (
    <strong {...props} className={cn("font-semibold", className)} />
  ),
  code: ({ node: _node, className, ...props }) => (
    <code {...props} className={cn("rounded bg-slate-100 px-1 font-mono text-xs", className)} />
  ),
  // Un bloc de code peut défiler horizontalement : focalisable et nommé pour le clavier (WCAG 2.1.1).
  pre: ({ node: _node, className, ...props }) => (
    <pre
      {...props}
      tabIndex={0}
      role="region"
      aria-label={i18n.t("legal:pages.code_block")}
      className={cn("mb-4 overflow-x-auto rounded-md bg-slate-100 p-3", className)}
    />
  ),
  blockquote: ({ node: _node, className, ...props }) => (
    <blockquote {...props} className={cn("mb-4 border-l-4 border-slate-200 pl-4 text-slate-600", className)} />
  ),
  hr: ({ node: _node, className, ...props }) => (
    <hr {...props} className={cn("my-8 border-slate-200", className)} />
  ),
};

export function LegalMarkdown({ markdown }: { markdown: string }) {
  return (
    <div className="break-words">
      <ReactMarkdown
        disallowedElements={DISALLOWED_ELEMENTS}
        remarkPlugins={REMARK_PLUGINS}
        urlTransform={defaultUrlTransform}
        components={components}
      >
        {markdown}
      </ReactMarkdown>
    </div>
  );
}
