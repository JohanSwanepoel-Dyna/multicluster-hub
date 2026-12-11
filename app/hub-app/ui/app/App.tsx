import { PageLayout } from "@dynatrace/strato-components/layouts";
import React from "react";
import { Route, Routes } from "react-router-dom";
import { Header } from "./components/Header";
import { Shell } from "./components/Shell";
import { HubDataProvider } from "./HubData";
import { Home } from "./pages/Home";
import { Issue } from "./pages/Issue";

// The provider wraps the header too: its "Collect now" button reloads the same data the pages show.
export const App = () => (
  <HubDataProvider>
    <PageLayout>
      <PageLayout.Header>
        <Header />
      </PageLayout.Header>
      <PageLayout.Content>
        <Shell>
          <Routes>
            <Route path="/" element={<Home />} />
            <Route path="/issue" element={<Issue />} />
          </Routes>
        </Shell>
      </PageLayout.Content>
    </PageLayout>
  </HubDataProvider>
);
