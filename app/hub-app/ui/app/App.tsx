import { PageLayout } from "@dynatrace/strato-components/layouts";
import React from "react";
import { Route, Routes } from "react-router-dom";
import { Header } from "./components/Header";
import { Shell } from "./components/Shell";
import { HubDataProvider } from "./HubData";
import { Home } from "./pages/Home";
import { Issue } from "./pages/Issue";

export const App = () => (
  <PageLayout>
    <PageLayout.Header>
      <Header />
    </PageLayout.Header>
    <PageLayout.Content>
      <HubDataProvider>
        <Shell>
          <Routes>
            <Route path="/" element={<Home />} />
            <Route path="/issue" element={<Issue />} />
          </Routes>
        </Shell>
      </HubDataProvider>
    </PageLayout.Content>
  </PageLayout>
);
