import React from "react";
import ReactDOM from "react-dom/client";
import { BrowserRouter, Navigate, Route, Routes } from "react-router-dom";
import "./styles.css";
import Layout from "./components/Layout";
import Home from "./pages/Home";
import Dvn from "./pages/Dvn";
import DvnCheck from "./pages/DvnCheck";
import Snap from "./pages/Snap";
import SnapDemo from "./pages/SnapDemo";
import Approvals from "./pages/Approvals";
import Bot from "./pages/Bot";
import BotAudit from "./pages/BotAudit";

ReactDOM.createRoot(document.getElementById("root")!).render(
  <React.StrictMode>
    <BrowserRouter>
      <Routes>
        <Route element={<Layout />}>
          <Route index element={<Home />} />
          <Route path="dvn" element={<DvnCheck />} />
          <Route path="dvn/grades" element={<Dvn />} />
          <Route path="snap" element={<Snap />} />
          <Route path="snap/demo" element={<SnapDemo />} />
          <Route path="approvals" element={<Approvals />} />
          <Route path="approvals/fork-checks" element={<Bot />} />
          <Route path="bot" element={<Navigate to="/approvals/fork-checks" replace />} />
          <Route path="bot-audit" element={<BotAudit />} />
          <Route path="*" element={<Home />} />
        </Route>
      </Routes>
    </BrowserRouter>
  </React.StrictMode>,
);
