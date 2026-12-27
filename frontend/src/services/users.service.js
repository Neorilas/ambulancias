import api from './api.js';

export const usersService = {
  list(params = {}) {
    return api.get('/users', { params }).then(r => r.data);
  },
  create(data) {
    return api.post('/users', data).then(r => r.data.data);
  },
  update(id, data) {
    return api.put(`/users/${id}`, data).then(r => r.data.data);
  },
  delete(id) {
    return api.delete(`/users/${id}`).then(r => r.data);
  },
  resetPassword(id, data = {}) {
    return api.post(`/users/${id}/reset-password`, data).then(r => r.data.data);
  },
  listRoles() {
    return api.get('/users/roles').then(r => r.data.data);
  },
};
