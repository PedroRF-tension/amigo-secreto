"use client";

import { ArrowRightFromSquare, Gift } from "@gravity-ui/icons";
import { Button, Tooltip } from "@heroui/react";
import { Navbar } from "@heroui-pro/react";
import Link from "next/link";
import { lock } from "../actions";

export function PanelNavbar() {
  return (
    <Navbar className="panel-navbar" maxWidth="lg">
      <Navbar.Header>
        <Navbar.Brand className="py-1.5" render={(props) => <Link {...(props as React.ComponentProps<typeof Link>)} href="/" />}>
          <span className="flex items-center gap-2.5">
            <span className="bg-festive-soft text-festive flex size-8 items-center justify-center rounded-xl">
              <Gift className="size-[18px]" />
            </span>
            <span className="font-display text-lg font-semibold">Amigo Secreto</span>
          </span>
        </Navbar.Brand>
        <Navbar.Spacer />
        <form action={lock}>
          <Tooltip>
            <Button aria-label="Sair" className="text-muted" isIconOnly type="submit" variant="ghost">
              <ArrowRightFromSquare />
            </Button>
            <Tooltip.Content>Sair</Tooltip.Content>
          </Tooltip>
        </form>
      </Navbar.Header>
    </Navbar>
  );
}
