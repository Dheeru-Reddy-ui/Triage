import { Card, CardContent, CardDescription, CardHeader, CardTitle, Logo } from "@triage/ui";
import type { ReactNode } from "react";

export function AuthShell({
  title,
  description,
  children,
  footer,
}: {
  title: string;
  description?: ReactNode;
  children: ReactNode;
  footer?: ReactNode;
}) {
  return (
    <main className="mx-auto flex min-h-dvh max-w-md flex-col justify-center gap-6 px-6 py-12">
      <a href="/" aria-label="TRiage home" className="self-start">
        <Logo />
      </a>
      <Card>
        <CardHeader>
          <CardTitle as="h1">{title}</CardTitle>
          {description ? <CardDescription>{description}</CardDescription> : null}
        </CardHeader>
        <CardContent>{children}</CardContent>
      </Card>
      {footer ? <div className="text-sm text-ink-muted">{footer}</div> : null}
    </main>
  );
}

export function FormError({ message }: { message?: string }) {
  return message ? (
    <p role="alert" className="rounded-md bg-block-soft px-3 py-2 text-sm text-block">
      {message}
    </p>
  ) : null;
}
