import { useEffect, useState } from "react";
import { Badge, Nav } from "react-bootstrap";
import { NavLink } from "react-router-dom";
import { fetchHandoffTickets } from "../../../api/aiReceptionist";
import "../../../styles/layouts.css";
import logo from '../../../assets/logo.png';

const Icon = {
  overview: (<svg width="18" height="18" viewBox="0 0 24 24"><path d="M3 13h8V3H3v10zm0 8h8v-6H3v6zm10 0h8V11h-8v10zm0-18v6h8V3h-8z" fill="currentColor"/></svg>),
  calendar: (<svg width="18" height="18" viewBox="0 0 24 24"><path d="M7 10h5v5H7z" fill="currentColor"/><path d="M19 4h-1V2h-2v2H8V2H6v2H5a2 2 0 00-2 2v12a2 2 0 002 2h14a2 2 0 002-2V6a2 2 0 00-2-2zm0 14H5V9h14v9z" fill="currentColor"/></svg>),
  ticket: (<svg width="18" height="18" viewBox="0 0 24 24"><path d="M21 5h-8l-1-1h-2l-1 1H3v6h1a2 2 0 010 4H3v6h16l1 1h2l1-1h2v-6h-1a2 2 0 010-4h1V5z" fill="currentColor"/></svg>),
  event: (<svg width="18" height="18" viewBox="0 0 24 24"><path d="M7 10h5v5H7z" fill="currentColor"/><path d="M19 4h-1V2h-2v2H8V2H6v2H5a2 2 0 00-2 2v12a2 2 0 002 2h14a2 2 0 002-2V6a2 2 0 00-2-2zm0 14H5V9h14v9z" fill="currentColor"/></svg>),
  handoff: (<svg width="18" height="18" viewBox="0 0 24 24"><path d="M20 2H4c-1.1 0-2 .9-2 2v18l4-4h14c1.1 0 2-.9 2-2V4c0-1.1-.9-2-2-2z" fill="currentColor"/></svg>),
};

export default function RecepSidebar() {
  const [newHandoffCount, setNewHandoffCount] = useState<number>(0);

  useEffect(() => {
    let alive = true;
    const loadCount = async () => {
      try {
        const res = await fetchHandoffTickets({ status: 'NEW' });
        if (alive) setNewHandoffCount(res.counts?.newCount || 0);
      } catch {
        // Ignore polling errors
      }
    };
    void loadCount();
    const interval = setInterval(() => void loadCount(), 30000);
    return () => {
      alive = false;
      clearInterval(interval);
    };
  }, []);

  return (
    <aside className="admin-sidebar">
      <div className="brand">
        <img src={logo} alt="Clinic Booking" />
        <span>Clinic Booking</span>
      </div>
      <div>
        <Nav className="menu">
          <Nav.Link as={NavLink} to="/receptionist/dashboard" end className="item">
            <span className="icon">{Icon.overview}</span>
            Tổng quan
          </Nav.Link>
          <Nav.Link as={NavLink} to="/receptionist/handoffs" className="item d-flex align-items-center justify-content-between">
            <span>
              <span className="icon">{Icon.handoff}</span>
              Hàng đợi Chat AI
            </span>
            {newHandoffCount > 0 && (
              <Badge bg="danger" pill className="ms-2">
                {newHandoffCount}
              </Badge>
            )}
          </Nav.Link>
          <Nav.Link as={NavLink} to="/receptionist/knowledge" className="item">
            <span className="icon">{Icon.overview}</span>
            Knowledge Base
          </Nav.Link>
          <Nav.Link as={NavLink} to="/receptionist/shift" className="item">
            <span className="icon">{Icon.calendar}</span>
            Ca làm việc
          </Nav.Link>
          <Nav.Link as={NavLink} to="/receptionist/shift-cancellations" className="item">
            <span className="icon">{Icon.event}</span>
            Duyệt hủy ca
          </Nav.Link>
          <Nav.Link as={NavLink} to="/receptionist/appointment" className="item">
            <span className="icon">{Icon.overview}</span>
            Lịch hẹn
          </Nav.Link>
          <Nav.Link as={NavLink} to="/receptionist/events" className="item">
            <span className="icon">{Icon.event}</span>
            Sự kiện
          </Nav.Link>
          <Nav.Link as={NavLink} to="/receptionist/vouchers" className="item">
            <span className="icon">{Icon.ticket}</span>
            Phiếu giảm giá
          </Nav.Link>
        </Nav>
      </div>
    </aside>
  );
}