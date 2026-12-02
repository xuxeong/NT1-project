import pytest
from httpx import ASGITransport, AsyncClient

from app.api import dispatch as dispatch_api
from app.api import neolix as neolix_api
from app.api import vehicles as vehicles_api
from app.main import app
from app.simulator.vehicle_sim import VehicleSimulator


def _auth_params(token: str):
    import hashlib

    ts = "1700000000"
    nonce = "42"
    sig = hashlib.sha1("".join(sorted(["student-mock-secret", ts, nonce])).encode("utf-8")).hexdigest()
    return {"signature": sig, "timeStamp": ts, "nonce": nonce, "access_token": token}


@pytest.mark.asyncio
async def test_manager_virtual_account_login_vehicle_assignment_and_notifications(
    isolated_simulator_database, monkeypatch
):
    sim = VehicleSimulator()
    monkeypatch.setattr(dispatch_api, "simulator", sim)
    monkeypatch.setattr(vehicles_api, "simulator", sim)
    monkeypatch.setattr(neolix_api, "simulator", sim)

    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
        # 1. DB에 사전 적재된 가상 담당자 계정 3개(manager1, manager2, admin) 목록 확인
        mgrs_res = await client.get("/api/managers")
        assert mgrs_res.status_code == 200
        managers = mgrs_res.json()["managers"]
        assert {m["user_id"] for m in managers} == {"manager1", "manager2", "admin"}

        # 2. 담당자 로그인 성공 및 실패 검증 (회원가입 없이 DB 가상 계정 로그인)
        bad_login = await client.post("/api/managers/login", json={"user_id": "manager1", "password": "wrong"})
        assert bad_login.status_code == 401

        login1 = await client.post("/api/managers/login", json={"user_id": "manager1", "password": "1234"})
        assert login1.status_code == 200
        mgr1_data = login1.json()["manager"]
        assert mgr1_data["assigned_vehicle_ids"] == ["X3S1181"]
        assert mgr1_data["phone"] == "010-1111-2222"

        # 3. 담당자 연락처 변경 API 검증
        patch_res = await client.patch(
            "/api/managers/manager1/contact",
            json={"name": "김관제 팀장", "phone": "010-5555-7777"},
        )
        assert patch_res.status_code == 200
        assert patch_res.json()["manager"]["phone"] == "010-5555-7777"

        # 4. 계정별 할당 차량 조회 필터링 검증 (기존 userId 미전달 시 전체 차량 반환 하위호환 유지)
        all_v = (await client.get("/api/vehicles")).json()
        assert [v["id"] for v in all_v] == ["X3S1181", "X3S1182"]

        m1_v = (await client.get("/api/vehicles", params={"user_id": "manager1"})).json()
        assert [v["id"] for v in m1_v] == ["X3S1181"]

        m2_v = (await client.get("/api/vehicles", params={"user_id": "manager2"})).json()
        assert [v["id"] for v in m2_v] == ["X3S1182"]

        # 학생 앱 공식 API (GET /openapi-server/slvapi/getVehicleList?userId=...) 필터링 연동 확인
        tok_res = await client.get(
            "/auth/oauth/token",
            params={
                "client_id": "student-mock-app",
                "client_secret": "student-mock-secret",
                "grant_type": "client_credentials",
            },
        )
        token = tok_res.json()["access_token"]
        headers = {"X-From": "student-android"}

        app_all = await client.get(
            "/openapi-server/slvapi/getVehicleList",
            params=_auth_params(token),
            headers=headers,
        )
        assert [v["vin"] for v in app_all.json()["data"]] == ["X3S1181", "X3S1182"]

        app_m1 = await client.get(
            "/openapi-server/slvapi/getVehicleList",
            params={**_auth_params(token), "userId": "manager1"},
            headers=headers,
        )
        assert [v["vin"] for v in app_m1.json()["data"]] == ["X3S1181"]

        # 5. 차량 출발(DEPARTED)·고장(FAULT_REPORT)·도착(ARRIVED) 시 담당자 연락처로 알림이 기록되는지 검증
        sim.start_dispatch_coordinate("X3S1181", 36.7297202, 127.4423425, target_name="제1시험동")
        sim.report_fault("X3S1181", 1, "타이어 공기압 경고")

        fault_notifs = (
            await client.get("/api/managers/notifications", params={"user_id": "manager1"})
        ).json()["notifications"]
        assert len(fault_notifs) == 2
        assert [n["trigger_type"] for n in fault_notifs] == ["FAULT_REPORT", "DEPARTED"]
        assert fault_notifs[0]["contact_phone"] == "010-5555-7777"
        assert "타이어 공기압 경고" in fault_notifs[0]["message"]
        assert fault_notifs[0]["created_at"].endswith("Z")
        assert fault_notifs[1]["created_at"].endswith("Z")

        # 고장 해제 후 주행 재개 -> 목적지 도착(ARRIVED) 시 도착 알림 발송 확인
        sim.report_fault("X3S1181", 0)
        sim.resume("X3S1181")
        for _ in range(1000):
            sim.tick_one_second()
            if sim.get_vehicle("X3S1181").task_status == 'completed':
                break

        all_notifs = (
            await client.get("/api/managers/notifications", params={"user_id": "manager1"})
        ).json()["notifications"]
        assert len(all_notifs) == 3
        assert [n["trigger_type"] for n in all_notifs] == ["ARRIVED", "FAULT_REPORT", "DEPARTED"]
        assert "제1시험동" in all_notifs[0]["message"]
        assert all_notifs[0]["contact_phone"] == "010-5555-7777"


@pytest.mark.asyncio
async def test_notification_recipient_selection_sender_and_restart_restore(
    isolated_simulator_database, monkeypatch
):
    sim = VehicleSimulator()
    monkeypatch.setattr(dispatch_api, "simulator", sim)
    monkeypatch.setattr(vehicles_api, "simulator", sim)
    monkeypatch.setattr(neolix_api, "simulator", sim)

    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
        tok_res = await client.get(
            "/auth/oauth/token",
            params={
                "client_id": "student-mock-app",
                "client_secret": "student-mock-secret",
                "grant_type": "client_credentials",
            },
        )
        token = tok_res.json()["access_token"]
        headers = {"X-From": "student-android"}

        # 1. admin이 1호차를 출발시키며 알림 받을 담당자를 manager1으로 지정
        disp_res = await client.post(
            "/api/dispatch",
            json={
                "vehicle_id": "X3S1181",
                "kind": "point",
                "target_name": "충북대 VILS 시험장",
                "target_lat": 36.7297202,
                "target_lng": 127.4423425,
                "notify_user_id": "manager1",
                "dispatcher_user_id": "admin",
            },
        )
        assert disp_res.status_code == 200

        # 출발(DEPARTED) 알림은 지정된 manager1에게만 가고, admin에게는 가지 않음. 보낸 사람은 admin.
        m1_notifs = (
            await client.get("/api/managers/notifications", params={"user_id": "manager1"})
        ).json()["notifications"]
        admin_notifs = (
            await client.get("/api/managers/notifications", params={"user_id": "admin"})
        ).json()["notifications"]
        assert len(m1_notifs) == 1
        assert m1_notifs[0]["trigger_type"] == "DEPARTED"
        assert m1_notifs[0]["sender"] == {
            "user_id": "admin",
            "name": "최총괄 (전체 관제)",
            "phone": "010-9999-0000",
        }
        assert m1_notifs[0]["created_at"].endswith("Z")
        assert admin_notifs == []

        # 2. manager1이 고장 신고(reporter_user_id="manager1") -> 1호차 담당자 전원(manager1, admin)에게 발송 + sender=manager1
        fault_res = await client.post(
            "/mock/vehicles/X3S1181/fault",
            params=_auth_params(token),
            headers=headers,
            json={"faultStatus": 1, "reason": "센서 이상 감지", "reporter_user_id": "manager1"},
        )
        assert fault_res.status_code == 200

        admin_notifs = (
            await client.get("/api/managers/notifications", params={"user_id": "admin"})
        ).json()["notifications"]
        assert len(admin_notifs) == 1
        assert admin_notifs[0]["trigger_type"] == "FAULT_REPORT"
        assert admin_notifs[0]["sender"] == {
            "user_id": "manager1",
            "name": "김관제 (1호차 담당)",
            "phone": "010-1111-2222",
        }

        # 3. 서버 재시작 모사 후 고장 해제·재개·도착 시에도 처음 지정한 notify_user_id(manager1)와 sender(admin)가 보존되는지 검증
        restarted_sim = VehicleSimulator()
        isolated_simulator_database.restore_or_seed_simulator(restarted_sim)
        restored_task = restarted_sim.get_vehicle("X3S1181").task
        assert restored_task is not None
        assert restored_task.notify_user_id == "manager1"
        assert restored_task.dispatcher_user_id == "admin"

        restarted_sim.report_fault("X3S1181", 0)
        restarted_sim.resume("X3S1181")
        for _ in range(1000):
            restarted_sim.tick_one_second()
            if restarted_sim.get_vehicle("X3S1181").task_status == "completed":
                break

        m1_after = (
            await client.get("/api/managers/notifications", params={"user_id": "manager1"})
        ).json()["notifications"]
        admin_after = (
            await client.get("/api/managers/notifications", params={"user_id": "admin"})
        ).json()["notifications"]
        assert [n["trigger_type"] for n in m1_after] == ["ARRIVED", "FAULT_REPORT", "DEPARTED"]
        assert m1_after[0]["sender"]["user_id"] == "admin"
        assert [n["trigger_type"] for n in admin_after] == ["FAULT_REPORT"]
