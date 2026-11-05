import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { BrowserRouter, NavLink, Route, Routes } from "react-router-dom";
import { Starfield } from "./components";
import BookPage from "./pages/Book";
import BooksPage from "./pages/Books";
import IdeasPage from "./pages/Ideas";
import ReaderPage from "./pages/Reader";
import ResearchPage from "./pages/Research";
import ShelfPage from "./pages/Shelf";
import UsagePage from "./pages/Usage";
import "./styles.css";

function App() {
  return (
    <>
      <Starfield />
      <div className="shell">
        <nav className="topnav">
          <NavLink to="/" className="brand" end>
            <svg viewBox="0 0 32 32" width="22" height="22" aria-hidden>
              <path d="M16 3l2.9 8.6L28 15l-9.1 3.4L16 27l-2.9-8.6L4 15l9.1-3.4z" fill="currentColor" />
            </svg>
            星墨
          </NavLink>
          <NavLink to="/" end>
            创意池
          </NavLink>
          <NavLink to="/shelf">书架</NavLink>
          <NavLink to="/books">书库</NavLink>
          <NavLink to="/research">调研</NavLink>
          <NavLink to="/usage">任务</NavLink>
        </nav>
        <main>
          <Routes>
            <Route path="/" element={<IdeasPage />} />
            <Route path="/shelf" element={<ShelfPage />} />
            <Route path="/read/:id" element={<ReaderPage />} />
            <Route path="/books" element={<BooksPage />} />
            <Route path="/books/:id" element={<BookPage />} />
            <Route path="/research" element={<ResearchPage />} />
            <Route path="/usage" element={<UsagePage />} />
          </Routes>
        </main>
      </div>
    </>
  );
}

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <BrowserRouter>
      <App />
    </BrowserRouter>
  </StrictMode>,
);
