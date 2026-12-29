import { createFileRoute, Link } from "@tanstack/react-router";
import { ResourcePage } from "@/components/resource-page";

export const Route = createFileRoute("/help")({
  head: () => ({
    meta: [
      { title: "Help · Scene Flow" },
      {
        name: "description",
        content: "Get help with sign-in, prompt controls, queued jobs and credit orders.",
      },
    ],
  }),
  component: Help,
});

function Help() {
  return (
    <ResourcePage title="Help">
      <section>
        <h2>How do I reset my password?</h2>
        <p>
          Open <Link to="/auth">Sign in</Link>, select Forgot password? and enter your email. Follow
          the link in the reset email. If the link has expired, request a new one.
        </p>
      </section>
      <section>
        <h2>Why is a control unavailable?</h2>
        <p>
          Type a prompt to enable Enhance. For reference images or voice, open model settings and
          select a video model that supports the feature. Check the message under your prompt for
          any missing inputs or credit limits.
        </p>
      </section>
      <section>
        <h2>My job hasn’t finished. Should I submit it again?</h2>
        <p>
          Check <Link to="/queue">Queue</Link> for updates. Keep Scene Flow open and stay signed in
          to help your jobs progress. Submitting again creates a separate job.
        </p>
      </section>
      <section>
        <h2>Where are my credits?</h2>
        <p>
          Open <Link to="/credits">Credits</Link> and select Upload receipt on your order. Choose a
          photo or screenshot (JPEG, PNG or WebP, up to 5 MB) and send it for review. If a transfer
          is pending review, wait for the operator to check it before making another payment. In
          test mode, use the sample receipt and do not transfer money.
        </p>
      </section>
    </ResourcePage>
  );
}
