import { login } from "./actions";

export default async function LoginPage({ searchParams }: { searchParams: Promise<{ error?: string }> }) {
  const { error } = await searchParams;
  return (
    <main>
      <h1>Sign in</h1>
      {error && <p role="alert">Wrong email or password.</p>}
      <form action={login}>
        <input id="email" name="email" type="email" placeholder="demo@example.com" />
        <input id="password" name="password" type="password" placeholder="demo" />
        <button type="submit">Sign in</button>
      </form>
    </main>
  );
}
