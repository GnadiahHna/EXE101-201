import { Navbar, Form, Button } from "react-bootstrap";
import { LogOut } from "lucide-react";
import NotificationBell from "../../common/NotificationBell";
import ThemeToggleSwitch from "../../common/ThemeToggleSwitch";
import "../../../styles/layouts.css";

type Props = {
  userName?: string;
  onLogout?: () => void;
};

export default function AdminTopbar({ userName = "Administrator", onLogout }: Props) {
  return (
    <Navbar className="admin-topbar" expand="md">
      <div className="search">
        <Form.Control
          className="searchbox"
          placeholder="Tìm kiếm bệnh nhân, lịch hẹn…"
          aria-label="Tìm kiếm bệnh nhân, lịch hẹn"
        />
      </div>

      <div className="actions">
        <ThemeToggleSwitch />
        <NotificationBell />

        <div className="profile">
          <span className="avatar" aria-hidden="true">
            {userName?.[0]?.toUpperCase()}
          </span>
          <span className="name">{userName}</span>
          <Button
            variant="light"
            className="logout d-inline-flex align-items-center gap-1"
            onClick={onLogout}
          >
            <LogOut size={15} strokeWidth={2} aria-hidden="true" />
            <span>Đăng xuất</span>
          </Button>
        </div>
      </div>
    </Navbar>
  );
}
