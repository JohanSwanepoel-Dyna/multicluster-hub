import React from "react";
import { Link } from "react-router-dom";
import { AppHeader } from "@dynatrace/strato-components/layouts";
import { CollectNow } from "./CollectNow";

export const Header = () => (
  <AppHeader>
    <AppHeader.Navigation>
      <AppHeader.Logo as={Link} to="/" />
      <AppHeader.NavigationItem as={Link} to="/">
        Control Tower
      </AppHeader.NavigationItem>
    </AppHeader.Navigation>
    <AppHeader.ActionItems>
      <CollectNow />
    </AppHeader.ActionItems>
  </AppHeader>
);
