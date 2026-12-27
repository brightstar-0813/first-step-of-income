from fsoi.agent.helped import Helped


def test_share_of_applications_without_help(tmp_path):
    h = Helped(tmp_path)
    for n in (54, 54, 58, 0, 6):                      # first look, nothing new, 4 sent, a new list, 6 sent
        h.look("p", n)
    h.by_user("p", "5|x", "5|x")
    s = Helped(tmp_path).status("p")
    assert (s["sent"], s["helped"], s["alone"]) == (10, 1, 90.0)
    assert Helped(tmp_path).status("nobody")["alone"] is None
