"use server";

import { cookies } from "next/headers";
import { redirect } from "next/navigation";

// Demo only: one fixed account, so PRWitness has a page behind a login to measure.
export async function login(form: FormData) {
  if (form.get("email") !== "demo@example.com" || form.get("password") !== "demo") redirect("/login?error=1");
  (await cookies()).set("session", "demo", { httpOnly: true, sameSite: "lax", path: "/" });
  redirect("/account");
}
