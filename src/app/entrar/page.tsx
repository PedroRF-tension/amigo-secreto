import { notFound, redirect } from "next/navigation";
import { connection } from "next/server";
import { adminEnabled, hasAdminSession } from "@/lib/admin/session";
import { BrandScreen } from "../(panel)/_components/brand-screen";
import { KeyForm } from "./key-form";

export default async function EntrarPage() {
  // ADMIN_KEY only exists at runtime. Without this, the build prerenders the 404 and keeps serving it.
  await connection();
  if (!adminEnabled()) notFound();
  if (await hasAdminSession()) redirect("/");

  return (
    <BrandScreen description="Digite a chave para abrir o painel." title="Amigo Secreto">
      <KeyForm />
    </BrandScreen>
  );
}
